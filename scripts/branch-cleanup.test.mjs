import { describe, expect, it } from "vitest";
import { client, closedPr, isOld, keepReason, openPrRefs, render, sweep, ticketOf } from "./branch-cleanup.mjs";

const REPO = "acme/app";
const API = "https://api.example.test";
const NOW = Date.parse("2026-11-29T12:00:00Z");
const daysAgo = (d) => new Date(NOW - d * 24 * 60 * 60 * 1000).toISOString();

/**
 * A fake GitHub REST API over a small model, in the shapes the real endpoints return. Records every request.
 * branches: [{ name, sha, protected?, date }]; pulls: [{ number, state, merged?, head, sha, base?, fork? }];
 * issues: { [number]: "open" | "closed" | <error status> } (a missing number answers 404).
 */
function fakeGitHub({ branches = [], pulls = [], issues = {}, repo = {}, graphql, perPage = 100, failCommit, deleteStatus } = {}) {
  const calls = [];
  const pr = (p) => ({
    number: p.number,
    state: p.state,
    merged_at: p.merged ? "2026-11-01T00:00:00Z" : null,
    head: { ref: p.head, sha: p.sha, repo: { full_name: p.fork ? "someone/fork" : REPO } },
    base: { ref: p.base ?? "main" },
  });
  const answer = (status, json, link) => ({ status, json: async () => json, headers: { get: (h) => (h === "link" ? (link ?? null) : null) } });
  const page = (items, url) => {
    const u = new URL(url);
    const n = Number(u.searchParams.get("page") ?? 1);
    const slice = items.slice((n - 1) * perPage, n * perPage);
    if (n * perPage >= items.length) return answer(200, slice);
    u.searchParams.set("page", String(n + 1));
    return answer(200, slice, `<${u.href}>; rel="next", <${u.href}>; rel="last"`);
  };
  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push({ method, url });
    const u = new URL(url);
    const path = decodeURIComponent(u.pathname);
    if (method === "POST" && path === "/graphql") return graphql ? answer(200, graphql) : answer(403, { message: "no" });
    if (method === "DELETE") {
      const name = path.replace(`/repos/${REPO}/git/refs/heads/`, "");
      if (deleteStatus) return answer(deleteStatus[name] ?? 204, deleteStatus[name] ? { message: "Reference does not exist" } : null);
      return answer(204, null);
    }
    if (path === `/repos/${REPO}`) return answer(200, { full_name: REPO, default_branch: "main", delete_branch_on_merge: true, ...repo });
    if (path === `/repos/${REPO}/branches`) {
      return page(
        branches.map((b) => ({ name: b.name, commit: { sha: b.sha }, protected: !!b.protected })),
        url,
      );
    }
    if (path.startsWith(`/repos/${REPO}/branches/`)) {
      const b = branches.find((x) => x.name === path.slice(`/repos/${REPO}/branches/`.length));
      return b ? answer(200, { name: b.name, commit: { sha: b.sha }, protected: !!b.protected }) : answer(404, { message: "Branch not found" });
    }
    if (path.startsWith(`/repos/${REPO}/commits/`)) {
      const sha = path.split("/").pop();
      if (sha === failCommit) return answer(500, { message: "boom" });
      const b = branches.find((x) => x.sha === sha);
      return b ? answer(200, { sha, commit: { committer: { date: b.date } } }) : answer(404, {});
    }
    if (path === `/repos/${REPO}/pulls`) {
      const state = u.searchParams.get("state");
      const head = u.searchParams.get("head");
      const list = pulls.filter((p) => p.state === state && (!head || `acme:${p.head}` === head)).map(pr);
      return page(list, url);
    }
    if (path.startsWith(`/repos/${REPO}/issues/`)) {
      const n = Number(path.split("/").pop());
      const state = issues[n];
      if (state === undefined) return answer(404, { message: "Not Found" });
      if (typeof state === "number") return answer(state, { message: "Resource not accessible by integration" });
      return answer(200, { number: n, state });
    }
    if (path.startsWith(`/repos/${REPO}/pulls/`)) {
      const p = pulls.find((x) => x.number === Number(path.split("/").pop()));
      return p ? answer(200, pr(p)) : answer(404, {});
    }
    return answer(404, { message: `no route ${method} ${path}` });
  };
  return {
    gh: client({ token: "t", apiUrl: API, fetch }),
    calls,
    deletes: () =>
      calls.filter((c) => c.method === "DELETE").map((c) => decodeURIComponent(new URL(c.url).pathname).replace(`/repos/${REPO}/git/refs/heads/`, "")),
  };
}

const names = (rows) => rows.map((r) => r.name).sort();

describe("branch-cleanup helpers (#403)", () => {
  it("keeps main, the default branch, polish-evidence, release/* and protected branches by name", () => {
    expect(keepReason("main", { defaultBranch: "trunk" })).toBeTruthy();
    expect(keepReason("trunk", { defaultBranch: "trunk" })).toBeTruthy();
    expect(keepReason("polish-evidence", { defaultBranch: "main" })).toBeTruthy();
    expect(keepReason("release/1.2", { defaultBranch: "main" })).toBeTruthy();
    expect(keepReason("agent/1-x", { defaultBranch: "main", isProtected: true })).toBe("protected");
    expect(keepReason("agent/1-x", { defaultBranch: "main" })).toBeNull();
    expect(keepReason("releases-notes", { defaultBranch: "main" })).toBeNull();
  });

  it("reads the ticket number from agent/<N>- branch names only", () => {
    expect(ticketOf("agent/403-branch-cleanup")).toBe(403);
    expect(ticketOf("agent/7-x")).toBe(7);
    expect(ticketOf("agent/x-7")).toBeNull();
    expect(ticketOf("agent/403")).toBeNull();
    expect(ticketOf("other/agent/4-x")).toBeNull();
    expect(ticketOf("ci-measure/x")).toBeNull();
  });

  it("is old only past 3 days, and never on an unreadable date", () => {
    expect(isOld(daysAgo(3.01), NOW)).toBe(true);
    expect(isOld(daysAgo(2.99), NOW)).toBe(false);
    expect(isOld(daysAgo(3), NOW)).toBe(false);
    expect(isOld(undefined, NOW)).toBe(false);
    expect(isOld("not a date", NOW)).toBe(false);
  });

  it("an open PR keeps its head (in this repo) and its base", () => {
    const refs = openPrRefs(
      [
        { number: 7, head: { ref: "agent/7-a", repo: { full_name: REPO } }, base: { ref: "agent/6-b" } },
        { number: 8, head: { ref: "fork-branch", repo: { full_name: "someone/fork" } }, base: { ref: "main" } },
      ],
      REPO,
    );
    expect(refs.get("agent/7-a")).toBe("head of open PR #7");
    expect(refs.get("agent/6-b")).toBe("base of open PR #7");
    expect(refs.has("fork-branch")).toBe(false);
  });
});

describe("branch-cleanup sweep (#403)", () => {
  const backlog = () => ({
    branches: [
      // main comes back unprotected while the ruleset is disabled: kept by name.
      { name: "main", sha: "m", date: daysAgo(30) },
      { name: "polish-evidence", sha: "pe", date: daysAgo(30) },
      { name: "release/1.0", sha: "r", date: daysAgo(30) },
      { name: "guarded", sha: "g", date: daysAgo(30), protected: true },
      { name: "agent/1-open", sha: "o", date: daysAgo(30) },
      { name: "agent/2-stack-base", sha: "sb", date: daysAgo(30) },
      { name: "agent/3-fresh", sha: "f", date: daysAgo(1) },
      { name: "agent/4-closed", sha: "c", date: daysAgo(10) },
      { name: "agent/5-merged", sha: "mg", date: daysAgo(10) },
      { name: "agent/6-merged-moved", sha: "mm2", date: daysAgo(10) },
      { name: "ci-measure/x", sha: "nopr", date: daysAgo(5) },
      { name: "gh-readonly-queue/main/pr-9-abc", sha: "q", date: daysAgo(20) },
    ],
    pulls: [
      { number: 1, state: "open", head: "agent/1-open", sha: "o" },
      { number: 10, state: "open", head: "agent/10-on-top", sha: "z", base: "agent/2-stack-base" },
      { number: 4, state: "closed", head: "agent/4-closed", sha: "c" },
      { number: 5, state: "closed", merged: true, head: "agent/5-merged", sha: "mg" },
      { number: 6, state: "closed", merged: true, head: "agent/6-merged-moved", sha: "mm1" },
    ],
  });

  it("deletes the stale backlog and keeps main, polish-evidence, release, protected, open-PR and fresh branches", async () => {
    const f = fakeGitHub({ ...backlog(), perPage: 5 });
    const report = await sweep({ gh: f.gh, repo: REPO, now: NOW });
    const gone = ["agent/4-closed", "agent/5-merged", "ci-measure/x", "gh-readonly-queue/main/pr-9-abc"];
    expect(names(report.deleted)).toEqual(gone);
    expect(f.deletes().sort()).toEqual(gone);
    expect(names(report.kept)).toEqual([
      "agent/1-open",
      "agent/2-stack-base",
      "agent/3-fresh",
      "agent/6-merged-moved",
      "guarded",
      "main",
      "polish-evidence",
      "release/1.0",
    ]);
    expect(report.kept.find((k) => k.name === "agent/6-merged-moved").reason).toMatch(/commits after its merged PR #6/);
    expect(report.failed).toEqual([]);
    expect(report.setting).toBe(true);
    expect(render(report).fail).toBe(false);
  });

  it("a dry run lists the same branches and sends no DELETE", async () => {
    const f = fakeGitHub(backlog());
    const report = await sweep({ gh: f.gh, repo: REPO, now: NOW, dryRun: true });
    expect(names(report.wouldDelete)).toEqual(["agent/4-closed", "agent/5-merged", "ci-measure/x", "gh-readonly-queue/main/pr-9-abc"]);
    expect(report.deleted).toEqual([]);
    expect(f.calls.every((c) => c.method === "GET")).toBe(true);
    const { markdown } = render(report);
    expect(markdown).toMatch(/dry run: nothing deleted/);
    expect(markdown).toMatch(/Would delete: 4/);
    expect(markdown).toContain("`gh-readonly-queue/main/pr-9-abc`");
  });

  it("fails loudly when delete_branch_on_merge is off, after cleaning up", async () => {
    const f = fakeGitHub({ ...backlog(), repo: { delete_branch_on_merge: false } });
    const report = await sweep({ gh: f.gh, repo: REPO, now: NOW });
    expect(report.deleted.length).toBe(4);
    const { fail, markdown } = render(report);
    expect(fail).toBe(true);
    expect(markdown).toMatch(/delete_branch_on_merge` is off/);
  });

  it("reads the setting from GraphQL when REST leaves it out, and fails when neither has it", async () => {
    const withGraphql = fakeGitHub({ repo: { delete_branch_on_merge: undefined }, graphql: { data: { repository: { deleteBranchOnMerge: true } } } });
    expect((await sweep({ gh: withGraphql.gh, repo: REPO, now: NOW })).setting).toBe(true);
    const neither = fakeGitHub({ repo: { delete_branch_on_merge: undefined } });
    const report = await sweep({ gh: neither.gh, repo: REPO, now: NOW });
    expect(report.setting).toBeNull();
    const { fail, markdown } = render(report);
    expect(fail).toBe(true);
    expect(markdown).toMatch(/could not read `delete_branch_on_merge`/);
  });

  it("an already-deleted branch counts as gone; another failed delete or lookup fails the run", async () => {
    const f = fakeGitHub({
      branches: [
        { name: "a", sha: "1", date: daysAgo(9) },
        { name: "b", sha: "2", date: daysAgo(9) },
        { name: "c", sha: "3", date: daysAgo(9) },
      ],
      deleteStatus: { a: 422, b: 403 },
      failCommit: "3",
    });
    const report = await sweep({ gh: f.gh, repo: REPO, now: NOW });
    expect(report.deleted).toEqual([{ name: "a", reason: expect.stringMatching(/already gone/) }]);
    expect(names(report.failed)).toEqual(["b", "c"]);
    expect(report.kept.find((k) => k.name === "c").reason).toBe("lookup failed");
    expect(render(report).fail).toBe(true);
  });

  // Released or reaped partial work (board.py release / reap) lives only on an agent/<N>- branch with no PR.
  const released = (issues) =>
    fakeGitHub({
      branches: [
        { name: "main", sha: "m", date: "2026-11-01T00:00:00Z" },
        { name: "agent/999-released-partial", sha: "rp", date: "2026-11-29T04:00:00Z" },
      ],
      issues,
    });
  const DEC_3 = Date.parse("2026-12-03T12:00:00Z");

  it("keeps a stale agent/N- branch with no PR while ticket #N is open", async () => {
    const f = released({ 999: "open" });
    const report = await sweep({ gh: f.gh, repo: REPO, now: DEC_3 });
    expect(report.kept).toContainEqual({ name: "agent/999-released-partial", reason: "ticket #999 is open" });
    expect(report.deleted).toEqual([]);
    expect(f.deletes()).toEqual([]);
    expect(render(report).fail).toBe(false);
  });

  it("deletes the same branch once ticket #N is closed, and when #N does not exist", async () => {
    for (const issues of [{ 999: "closed" }, {}]) {
      const f = released(issues);
      const report = await sweep({ gh: f.gh, repo: REPO, now: DEC_3 });
      expect(f.deletes()).toEqual(["agent/999-released-partial"]);
      expect(report.deleted).toEqual([{ name: "agent/999-released-partial", reason: "no open PR, last commit 2026-11-29T04:00:00Z" }]);
      expect(render(report).fail).toBe(false);
    }
  });

  it.each([403, 500])("a ticket lookup answering %i keeps the branch and fails the run", async (status) => {
    const f = released({ 999: status });
    const report = await sweep({ gh: f.gh, repo: REPO, now: DEC_3 });
    expect(f.deletes()).toEqual([]);
    expect(report.kept).toContainEqual({ name: "agent/999-released-partial", reason: "lookup failed" });
    expect(report.failed).toEqual([{ name: "agent/999-released-partial", reason: expect.stringMatching(new RegExp(`ticket #999: .*answered ${status}`)) }]);
    expect(render(report).fail).toBe(true);
  });

  it("a dry run reports an open ticket as kept, not as would delete", async () => {
    const f = released({ 999: "open" });
    const report = await sweep({ gh: f.gh, repo: REPO, now: DEC_3, dryRun: true });
    expect(report.wouldDelete).toEqual([]);
    expect(f.calls.every((c) => c.method === "GET")).toBe(true);
  });
});

describe("branch-cleanup closed PR (#403)", () => {
  const model = (over = {}) => ({
    branches: [
      { name: "agent/4-closed", sha: "c", date: daysAgo(0) },
      { name: "release/2.0", sha: "r", date: daysAgo(0) },
    ],
    pulls: [
      { number: 4, state: "closed", head: "agent/4-closed", sha: "c" },
      { number: 5, state: "closed", merged: true, head: "agent/4-closed", sha: "c" },
      { number: 6, state: "closed", head: "agent/4-closed", sha: "c", fork: true },
      { number: 7, state: "open", head: "agent/4-closed", sha: "c" },
      { number: 8, state: "closed", head: "agent/4-closed", sha: "old" },
      { number: 9, state: "closed", head: "release/2.0", sha: "r" },
      { number: 11, state: "closed", head: "agent/gone", sha: "x" },
    ],
    ...over,
  });

  it("deletes the head branch of a PR closed without merging, whatever its age", async () => {
    const m = model();
    m.pulls = m.pulls.filter((p) => p.number !== 7);
    const f = fakeGitHub(m);
    const report = await closedPr({ gh: f.gh, repo: REPO, number: 4 });
    expect(f.deletes()).toEqual(["agent/4-closed"]);
    expect(report.deleted[0].reason).toMatch(/closed without merging/);
  });

  it.each([
    [5, /was merged/],
    [6, /another repository/],
    [7, /is open/],
    [8, /commits since PR #8 closed/],
    [9, /release branch/],
    [11, /already gone/],
  ])("PR #%i keeps its branch", async (number, why) => {
    const f = fakeGitHub(model());
    const report = await closedPr({ gh: f.gh, repo: REPO, number });
    expect(f.deletes()).toEqual([]);
    expect(report.kept[0].reason).toMatch(why);
    expect(render(report).fail).toBe(false);
  });

  it("keeps the branch while another open PR uses it", async () => {
    const f = fakeGitHub(model());
    const report = await closedPr({ gh: f.gh, repo: REPO, number: 4 });
    expect(f.deletes()).toEqual([]);
    expect(report.kept[0].reason).toBe("head of open PR #7");
  });

  it("a dry run sends no DELETE", async () => {
    const m = model();
    m.pulls = m.pulls.filter((p) => p.number !== 7);
    const f = fakeGitHub(m);
    const report = await closedPr({ gh: f.gh, repo: REPO, number: 4, dryRun: true });
    expect(names(report.wouldDelete)).toEqual(["agent/4-closed"]);
    expect(f.deletes()).toEqual([]);
  });
});
