// Session status (#1378): Draft / In review / Approved / Shipped read from the handoff record and
// the PR's state. `gh` is always a mocked CommandRunner here; the real one is never run.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommandRunner } from "../handoff.js";
import { addNote, listNotes } from "./notes.js";
import {
  checkpoint,
  createSession,
  dropStep,
  forkSession,
  listSessions,
  loadSession,
  prNumberOf,
  recordHandoff,
  starStep,
  undo,
  type Session,
} from "./session.js";
import { shotsDir } from "./shots.js";
import {
  derivedStatus,
  discardSession,
  GH_PR_FIELDS,
  ghPrReader,
  parsePrView,
  rollUpChecks,
  routePath,
  sessionScreens,
  sessionStatus,
  type PullRequestState,
} from "./status.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

let root: string;
const write = (p: string, c: string) => writeFileSync(join(root, p), c);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inspa-status-test-"));
  cpSync(FIXTURE, root, { recursive: true });
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function twoSteps(): Promise<Session> {
  const s = await createSession(root, { name: "Invoice polish" });
  write("note.txt", "v1\n");
  await checkpoint(s, { kind: "prompt", prompt: "one", route: "/invoices?state=empty" });
  write("note.txt", "v2\n");
  await checkpoint(s, { kind: "prompt", prompt: "two", route: "/settings" });
  return s;
}

/** A mocked `gh`: answers `pr view` with `pr` (or fails), and records every call. */
function fakeGh(pr: Record<string, unknown> | null) {
  const calls: string[][] = [];
  const run: CommandRunner = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd !== "gh") return { code: 127, stdout: "", stderr: "not gh" };
    return pr ? { code: 0, stdout: JSON.stringify(pr), stderr: "" } : { code: 1, stdout: "", stderr: "no pull requests found" };
  };
  return { run, calls };
}

const open: PullRequestState = { number: 12, url: "https://github.com/acme/app/pull/12", state: "open", approved: false };

describe("derivedStatus", () => {
  const h = { branch: "inspa/x", step: 1, sha: "abc", at: "2026-11-11T00:00:00.000Z" };
  it("is Draft without a handoff, whatever the PR", () => {
    expect(derivedStatus(undefined, undefined)).toBe("draft");
    expect(derivedStatus(undefined, { ...open, state: "merged" })).toBe("draft");
  });
  it("reads In review, Approved, Shipped and Closed from the PR", () => {
    expect(derivedStatus(h, open)).toBe("in-review");
    expect(derivedStatus(h, { ...open, approved: true })).toBe("approved");
    expect(derivedStatus(h, { ...open, state: "merged", approved: true })).toBe("shipped");
    expect(derivedStatus(h, { ...open, state: "closed" })).toBe("closed");
  });
  it("collapses to Handed off when the PR can't be read", () => {
    expect(derivedStatus(h, undefined)).toBe("handed-off");
  });
});

describe("parsePrView / ghPrReader", () => {
  it("parses gh's JSON and rejects anything else", () => {
    expect(parsePrView('{"number":12,"url":"https://github.com/acme/app/pull/12","state":"OPEN","reviewDecision":"APPROVED"}')).toEqual({
      ...open,
      approved: true,
    });
    expect(parsePrView('{"number":3,"url":"u","state":"MERGED","reviewDecision":""}')).toEqual({ number: 3, url: "u", state: "merged", approved: false });
    expect(parsePrView("not json")).toBeUndefined();
    expect(parsePrView('{"number":"12","state":"OPEN"}')).toBeUndefined();
    expect(parsePrView('{"number":12,"state":"DRAFT"}')).toBeUndefined();
  });
  it("asks `gh pr view <ref> --json …` in the repo and gives undefined when gh fails or is missing", async () => {
    const ok = fakeGh({ number: 12, url: open.url, state: "OPEN", reviewDecision: "REVIEW_REQUIRED" });
    expect(await ghPrReader(ok.run)("/repo", "inspa/x")).toEqual(open);
    // One call carries everything the card shows (#1510): the draft flag and the checks ride along.
    expect(ok.calls).toEqual([["gh", "pr", "view", "inspa/x", "--json", GH_PR_FIELDS]]);
    for (const field of ["state", "reviewDecision", "title", "isDraft", "statusCheckRollup"]) expect(GH_PR_FIELDS.split(",")).toContain(field);
    expect(await ghPrReader(fakeGh(null).run)("/repo", "inspa/x")).toBeUndefined();
    const missing: CommandRunner = async () => ({ code: 127, stdout: "", stderr: "spawn gh ENOENT" });
    expect(await ghPrReader(missing)("/repo", "inspa/x")).toBeUndefined();
    const throwing: CommandRunner = async () => {
      throw new Error("boom");
    };
    expect(await ghPrReader(throwing)("/repo", "inspa/x")).toBeUndefined();
  });
});

describe("rollUpChecks (#1510)", () => {
  const run = (name: string, status: string, conclusion = "") => ({ __typename: "CheckRun", name, status, conclusion });
  it("has nothing to say without checks", () => {
    expect(rollUpChecks(undefined)).toBeUndefined();
    expect(rollUpChecks([])).toBeUndefined();
    expect(rollUpChecks("nope")).toBeUndefined();
  });
  it("passes when every check is done and none failed (skipped and neutral count as done)", () => {
    expect(rollUpChecks([run("build", "COMPLETED", "SUCCESS"), run("docs", "COMPLETED", "SKIPPED"), run("lint", "COMPLETED", "NEUTRAL")])).toEqual({
      state: "passing",
      total: 3,
      failed: 0,
    });
  });
  it("is running while a check is queued or in progress", () => {
    expect(rollUpChecks([run("build", "COMPLETED", "SUCCESS"), run("e2e", "IN_PROGRESS"), run("lint", "QUEUED")])).toEqual({
      state: "running",
      total: 3,
      failed: 0,
    });
    expect(rollUpChecks([{ __typename: "StatusContext", context: "ci", state: "PENDING" }])?.state).toBe("running");
  });
  it("fails with the first failing check's name, even while others still run", () => {
    expect(
      rollUpChecks([
        run("build", "COMPLETED", "SUCCESS"),
        run("lint", "COMPLETED", "FAILURE"),
        run("e2e", "IN_PROGRESS"),
        run("unit", "COMPLETED", "TIMED_OUT"),
      ]),
    ).toEqual({
      state: "failing",
      total: 4,
      failed: 2,
      failing: "lint",
    });
    // A commit status has a `context` and a `state`, no conclusion.
    expect(rollUpChecks([{ __typename: "StatusContext", context: "ci/deploy", state: "ERROR" }])).toEqual({
      state: "failing",
      total: 1,
      failed: 1,
      failing: "ci/deploy",
    });
  });
});

describe("the PR card's facts (#1510)", () => {
  it("parsePrView reads the title, the draft flag and the check roll-up from the same answer", () => {
    const pr = parsePrView(
      JSON.stringify({
        number: 12,
        url: open.url,
        state: "OPEN",
        reviewDecision: "",
        title: "  Invoice polish  ",
        isDraft: true,
        statusCheckRollup: [{ name: "lint", status: "COMPLETED", conclusion: "FAILURE" }],
      }),
    );
    expect(pr).toEqual({ ...open, title: "Invoice polish", draft: true, checks: { state: "failing", total: 1, failed: 1, failing: "lint" } });
    // An older answer without the new fields still parses, with nothing made up.
    expect(parsePrView(JSON.stringify({ number: 12, url: open.url, state: "OPEN", reviewDecision: "" }))).toEqual(open);
  });

  it("sessionStatus passes them on with one gh call, and leaves them out when gh can't answer", async () => {
    const s = await twoSteps();
    await recordHandoff(s, { branch: "inspa/invoice-polish", prUrl: open.url });
    const gh = fakeGh({
      number: 12,
      url: open.url,
      state: "OPEN",
      reviewDecision: "",
      title: "Invoice polish",
      isDraft: true,
      statusCheckRollup: [{ name: "build", status: "IN_PROGRESS", conclusion: "" }],
    });
    const info = await sessionStatus(s, ghPrReader(gh.run));
    expect(info.pr).toEqual({ number: 12, url: open.url, title: "Invoice polish", draft: true, checks: { state: "running", total: 1, failed: 0 } });
    expect(gh.calls).toHaveLength(1);

    const none = await sessionStatus(s, ghPrReader(fakeGh(null).run));
    expect(none.status).toBe("handed-off");
    expect(none.pr).toEqual({ number: 12, url: open.url });
  });
});

describe("recordHandoff + sessionStatus", () => {
  it("a session that was never handed off is a Draft, and gh is not asked", async () => {
    const s = await twoSteps();
    const gh = fakeGh({ number: 1, url: "u", state: "OPEN" });
    expect(await sessionStatus(s, ghPrReader(gh.run))).toEqual({ status: "draft", label: "Draft", changedSinceHandoff: false, changesSinceHandoff: 0 });
    expect(gh.calls).toEqual([]);
  });

  it("records the branch, the PR and the step, and survives a reload", async () => {
    const s = await twoSteps();
    const rec = await recordHandoff(s, { branch: "inspa/invoice-polish", prUrl: "https://github.com/acme/app/pull/12" });
    expect(rec).toMatchObject({
      branch: "inspa/invoice-polish",
      prUrl: "https://github.com/acme/app/pull/12",
      prNumber: 12,
      step: 2,
      sha: s.checkpoints[2]!.sha,
    });
    const again = await loadSession(root, s.id);
    expect(again.handoff).toEqual(rec);
    expect(prNumberOf("https://github.com/acme/app/pull/7/files")).toBe(7);
    expect(prNumberOf("https://example.com/compare/main...x")).toBeUndefined();
  });

  it("In review → Approved → Shipped follow the PR, read by its URL", async () => {
    const s = await twoSteps();
    await recordHandoff(s, { branch: "inspa/invoice-polish", prUrl: open.url });
    const gh = fakeGh({ number: 12, url: open.url, state: "OPEN", reviewDecision: "" });
    const first = await sessionStatus(s, ghPrReader(gh.run));
    expect(first).toEqual({
      status: "in-review",
      label: "In review",
      branch: "inspa/invoice-polish",
      pr: { number: 12, url: open.url },
      changedSinceHandoff: false,
      changesSinceHandoff: 0,
    });
    expect(gh.calls[0]).toEqual(["gh", "pr", "view", open.url, "--json", GH_PR_FIELDS]);
    expect((await sessionStatus(s, async () => ({ ...open, approved: true }))).label).toBe("Approved");
    expect((await sessionStatus(s, async () => ({ ...open, state: "merged" }))).label).toBe("Shipped");
    expect((await sessionStatus(s, async () => ({ ...open, state: "closed" }))).label).toBe("Closed");
  });

  it("without gh the last three collapse to Handed off, and the recorded PR number is kept", async () => {
    const s = await twoSteps();
    await recordHandoff(s, { branch: "inspa/invoice-polish", prUrl: open.url });
    const offline = async () => {
      throw new Error("offline");
    };
    for (const reader of [null, ghPrReader(fakeGh(null).run), offline]) {
      const info = await sessionStatus(s, reader);
      expect(info.status).toBe("handed-off");
      expect(info.label).toBe("Handed off");
      expect(info.pr).toEqual({ number: 12, url: open.url });
    }
  });

  it("a handoff without a PR is looked up by its branch (the designer opened the PR by hand)", async () => {
    const s = await twoSteps();
    await recordHandoff(s, { branch: "inspa/invoice-polish", prUrl: null });
    expect(s.handoff).not.toHaveProperty("prUrl");
    const gh = fakeGh({ number: 31, url: "https://github.com/acme/app/pull/31", state: "OPEN", reviewDecision: "APPROVED" });
    const info = await sessionStatus(s, ghPrReader(gh.run));
    expect(gh.calls[0]!.slice(0, 4)).toEqual(["gh", "pr", "view", "inspa/invoice-polish"]);
    expect(info).toMatchObject({ status: "approved", pr: { number: 31, url: "https://github.com/acme/app/pull/31" } });
    // No gh: handed off, no PR number to show.
    expect(await sessionStatus(s, null)).toEqual({
      status: "handed-off",
      label: "Handed off",
      branch: "inspa/invoice-polish",
      changedSinceHandoff: false,
      changesSinceHandoff: 0,
    });
  });

  it("says Changed since handoff once the session has steps after the handed-off one", async () => {
    const s = await twoSteps();
    await recordHandoff(s, { branch: "inspa/invoice-polish", prUrl: open.url });
    write("note.txt", "v3\n");
    await checkpoint(s, { kind: "prompt", prompt: "three" });
    expect(await sessionStatus(s, null)).toMatchObject({ changedSinceHandoff: true, changesSinceHandoff: 1 });
    // Undo back onto the handed-off step: nothing changed since.
    await undo(s);
    expect(await sessionStatus(s, null)).toMatchObject({ changedSinceHandoff: false, changesSinceHandoff: 0 });
    // Undo past it: the files differ from what was handed off, with no new steps to count.
    await undo(s);
    expect(await sessionStatus(s, null)).toMatchObject({ changedSinceHandoff: true, changesSinceHandoff: 0 });
  });

  it("dropping a handed-off step counts as changed", async () => {
    const s = await twoSteps();
    await recordHandoff(s, { branch: "inspa/invoice-polish" });
    await dropStep(s, 2);
    expect(await sessionStatus(s, null)).toMatchObject({ status: "handed-off", changedSinceHandoff: true, changesSinceHandoff: 0 });
  });

  it("a fork starts as a Draft: the handoff belongs to the session that was handed off", async () => {
    const s = await twoSteps();
    await recordHandoff(s, { branch: "inspa/invoice-polish", prUrl: open.url });
    const f = await forkSession(root, s.id);
    expect(f.handoff).toBeUndefined();
    expect((await sessionStatus(f, async () => open)).status).toBe("draft");
  });
});

describe("starStep", () => {
  it("stars a step with a one-line reason, keeps it across a reload, and removes it", async () => {
    const s = await twoSteps();
    await starStep(s, 2, "  The direction\n we agreed on  ");
    expect(s.checkpoints[2]!.star).toBe("The direction we agreed on");
    expect((await loadSession(root, s.id)).checkpoints[2]!.star).toBe("The direction we agreed on");
    await starStep(s, 2, null);
    expect((await loadSession(root, s.id)).checkpoints[2]).not.toHaveProperty("star");
  });
  it("needs a reason and a real step", async () => {
    const s = await twoSteps();
    await expect(starStep(s, 1, "   ")).rejects.toThrow(/one-line reason/);
    await expect(starStep(s, 0, "start")).rejects.toThrow(RangeError);
    await expect(starStep(s, 9, "nope")).rejects.toThrow(RangeError);
  });
});

describe("sessionScreens / routePath", () => {
  it("lists the pages the steps up to the current one were made on, without queries", async () => {
    const s = await twoSteps();
    expect(sessionScreens(s)).toEqual(["/invoices", "/settings"]);
    await undo(s);
    expect(sessionScreens(s)).toEqual(["/invoices"]);
    expect(routePath("/a/b?x=1#y")).toBe("/a/b");
    expect(routePath("nope")).toBeUndefined();
    expect(routePath(undefined)).toBeUndefined();
  });

  it("counts every page a step shows on, until it is taken back", () => {
    const step = (over: object) => ({ sha: "", at: "", ...over }) as Session["checkpoints"][number];
    const all = [
      step({}),
      step({ route: "/invoices/7", pages: ["/invoices/:id", "/customers"] }),
      step({ route: "/about" }),
      step({ route: "/about", reverts: [1] }),
    ];
    expect(sessionScreens({ checkpoints: all, cur: 2 })).toEqual(["/invoices/7", "/customers", "/about"]);
    expect(sessionScreens({ checkpoints: all, cur: 3 })).toEqual(["/about"]);
  });
});

describe("discardSession", () => {
  it("removes the ref, the metadata, the notes and the screenshots; files and other sessions stay", async () => {
    const s = await twoSteps();
    const other = await createSession(root, { name: "Other" });
    await addNote(s, { src: "src/App.tsx:1:1", text: "keep the spacing" });
    mkdirSync(shotsDir(root, s.id), { recursive: true });
    writeFileSync(join(shotsDir(root, s.id), "1.json"), "{}");
    const tree = git(root, "status", "--porcelain");

    await discardSession(s);

    expect(existsSync(join(root, ".inspa", "sessions", `${s.id}.json`))).toBe(false);
    expect(existsSync(join(root, ".inspa", "sessions", s.id))).toBe(false);
    expect(existsSync(join(root, ".inspa", "session-notes", `${s.id}.json`))).toBe(false);
    expect(await listNotes(s)).toEqual([]);
    expect(git(root, "for-each-ref", s.ref).trim()).toBe("");
    expect((await listSessions(root)).map((x) => x.id)).toEqual([other.id]);
    expect(git(root, "status", "--porcelain")).toBe(tree);
    await expect(loadSession(root, s.id)).rejects.toThrow(/No session/);
  });
});
