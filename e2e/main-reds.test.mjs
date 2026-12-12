// main's reds skipped on PRs (#1362): only the tests that failed on main's latest completed main-e2e run, at most 10,
// and nothing at all whenever that list can't be known exactly.
import { describe, expect, it } from "vitest";
import { MAX_SKIPS, failedTests, mainReds, summaryMarkdown, testListFile, testListLine } from "./main-reds.mjs";

const ESC = String.fromCharCode(27);
const TS = "2026-12-11T17:01:02.1234567Z ";

/** A shard log as the API serves it: timestamps, colour codes, the list reporter's footer. */
function shardLog({ failed = [], flaky = [], passed = 150 } = {}) {
  const lines = [
    "##[group]Run npx playwright test",
    `  ✘  185 [e2e] › e2e/a.spec.ts:10:1 › one (retry #1) (12.0s)`,
    "",
    "  1) [e2e] › e2e/flaky.spec.ts:3:1 › flaky one ───",
  ];
  if (failed.length) lines.push(`${ESC}[31m  ${failed.length} failed${ESC}[39m`, ...failed.map((t) => `${ESC}[31m    ${t} ${ESC}[39m`));
  if (flaky.length) lines.push(`${ESC}[33m  ${flaky.length} flaky${ESC}[39m`, ...flaky.map((t) => `    ${t}`));
  lines.push("  2 skipped", `  ${passed} passed (10.0m)`, "##[error]Process completed with exit code 1.");
  return lines.map((l) => TS + l).join("\n");
}

const RN4 = "[e2e] › e2e/editor-runs.spec.ts:1675:1 › RN-4: locking the held element mid-run takes the aura";
const SF5 = "[e2e] › e2e/editor-surfaces.spec.ts:88:3 › tooltips › SF-5: a tooltip waits 300 ms";

/** A stub of `gh api`: a map from path (prefix) to body, or an Error to throw. */
function stubApi(routes) {
  const calls = [];
  const api = async (path) => {
    calls.push(path);
    const key = Object.keys(routes).find((k) => path.startsWith(k));
    if (!key) throw new Error(`unexpected ${path}`);
    const body = routes[key];
    if (body instanceof Error) throw body;
    return typeof body === "string" ? body : JSON.stringify(body);
  };
  return { api, calls };
}

const REPO = "o/r";
const LIST = `repos/${REPO}/actions/workflows/main-e2e.yml/runs?branch=main&status=completed&per_page=1`;
const run = (conclusion) => ({ workflow_runs: [{ id: 7, html_url: "https://x/runs/7", head_sha: "abcdef123", conclusion }] });
const jobs = (...list) => ({ jobs: list.map(([id, name, conclusion]) => ({ id, name, conclusion })) });

describe("testListLine", () => {
  it("drops the project, the line and column, and the testDir", () => {
    expect(testListLine(RN4)).toBe("editor-runs.spec.ts › RN-4: locking the held element mid-run takes the aura");
    expect(testListLine(SF5)).toBe("editor-surfaces.spec.ts › tooltips › SF-5: a tooltip waits 300 ms");
    expect(testListLine("e2e/sub/x.spec.ts:1 › t ")).toBe("sub/x.spec.ts › t");
  });

  it("refuses what isn't a spec test under e2e/", () => {
    expect(testListLine("[e2e] › e2e/x.spec.ts:1:1")).toBeNull();
    expect(testListLine("[e2e] › other/x.spec.ts:1:1 › t")).toBeNull();
    expect(testListLine("[e2e] › e2e/x.ts:1:1 › t")).toBeNull();
    expect(testListLine("2 skipped")).toBeNull();
  });
});

describe("failedTests", () => {
  it("reads only the `N failed` block: a flaky test (passed on its retry) is never listed", () => {
    expect(failedTests(shardLog({ failed: [RN4, SF5], flaky: ["[e2e] › e2e/flaky.spec.ts:3:1 › flaky one"] }))).toEqual([
      "editor-runs.spec.ts › RN-4: locking the held element mid-run takes the aura",
      "editor-surfaces.spec.ts › tooltips › SF-5: a tooltip waits 300 ms",
    ]);
  });

  it("is null when there is no footer or the block doesn't hold N readable lines", () => {
    expect(failedTests("##[error]build failed")).toBeNull();
    expect(failedTests(shardLog({ flaky: [RN4] }))).toBeNull();
    const short = shardLog({ failed: [RN4, SF5] }).replace(/\n[^\n]*SF-5[^\n]*/, "");
    expect(failedTests(short)).toBeNull();
    expect(failedTests(shardLog({ failed: ["[e2e] › somewhere else › t"] }))).toBeNull();
  });
});

describe("mainReds", () => {
  it("skips the failed tests of every red e2e shard of the latest completed run, deduped and sorted", async () => {
    const { api, calls } = stubApi({
      [LIST]: run("failure"),
      [`repos/${REPO}/actions/runs/7/jobs`]: jobs(
        [1, "e2e (1)", "success"],
        [2, "e2e (2)", "failure"],
        [3, "e2e (3)", "failure"],
        [4, "unit", "failure"],
        [5, "perf", "failure"],
      ),
      [`repos/${REPO}/actions/jobs/2/logs`]: shardLog({ failed: [SF5, RN4] }),
      [`repos/${REPO}/actions/jobs/3/logs`]: shardLog({ failed: [RN4] }),
    });
    const plan = await mainReds({ api, repo: REPO });
    expect(plan.tests).toEqual([
      "editor-runs.spec.ts › RN-4: locking the held element mid-run takes the aura",
      "editor-surfaces.spec.ts › tooltips › SF-5: a tooltip waits 300 ms",
    ]);
    expect(plan.run).toMatchObject({ id: 7, sha: "abcdef1" });
    // unit and perf are not e2e shards: their logs are never read.
    expect(calls.filter((c) => c.includes("/logs"))).toEqual([`repos/${REPO}/actions/jobs/2/logs`, `repos/${REPO}/actions/jobs/3/logs`]);
  });

  it("reads a named run instead of the latest one", async () => {
    const { api } = stubApi({
      [`repos/${REPO}/actions/runs/9/jobs`]: jobs([2, "e2e (2)", "failure"]),
      [`repos/${REPO}/actions/runs/9`]: { id: 9, html_url: "u", head_sha: "1", conclusion: "failure" },
      [`repos/${REPO}/actions/jobs/2/logs`]: shardLog({ failed: [RN4] }),
    });
    expect((await mainReds({ api, repo: REPO, runId: "9" })).tests).toHaveLength(1);
  });

  const nothing = [
    ["no completed run", { [LIST]: { workflow_runs: [] } }, /no completed main-e2e run/],
    ["the latest run is green", { [LIST]: run("success") }, /is green/],
    ["the latest run was cancelled", { [LIST]: run("cancelled") }, /ended `cancelled`/],
    ["the run list fails", { [LIST]: new Error("HTTP 403: Resource not accessible by integration") }, /API failed reading main-e2e's runs \(HTTP 403/],
    ["the job list fails", { [LIST]: run("failure"), [`repos/${REPO}/actions/runs/7/jobs`]: new Error("HTTP 502") }, /API failed reading the run's jobs/],
    [
      "a log can't be read",
      {
        [LIST]: run("failure"),
        [`repos/${REPO}/actions/runs/7/jobs`]: jobs([2, "e2e (2)", "failure"]),
        [`repos/${REPO}/actions/jobs/2/logs`]: new Error("HTTP 410"),
      },
      /log of `e2e \(2\)`/,
    ],
    [
      "a red shard's failures can't be read (it timed out, or failed before the tests)",
      {
        [LIST]: run("failure"),
        [`repos/${REPO}/actions/runs/7/jobs`]: jobs([2, "e2e (2)", "failure"], [3, "e2e (3)", "cancelled"]),
        [`repos/${REPO}/actions/jobs/2/logs`]: shardLog({ failed: [RN4] }),
        [`repos/${REPO}/actions/jobs/3/logs`]: "##[error]The job has exceeded the maximum execution time",
      },
      /failing tests of `e2e \(3\)` \(cancelled\) could not be read/,
    ],
    [
      "only unit or perf is red",
      { [LIST]: run("failure"), [`repos/${REPO}/actions/runs/7/jobs`]: jobs([4, "unit", "failure"], [1, "e2e (1)", "success"]) },
      /no red e2e test/,
    ],
  ];
  it.each(nothing)("skips nothing when %s, and says why", async (_, routes, reason) => {
    const plan = await mainReds({ api: stubApi(routes).api, repo: REPO });
    expect(plan.tests).toEqual([]);
    expect(plan.reason).toMatch(reason);
    expect(testListFile(plan)).toBe("");
    expect(summaryMarkdown(plan)).toMatch(/Skipping nothing: .*Every planned test runs\./);
  });

  it(`skips nothing over the cap of ${MAX_SKIPS}, and exactly ${MAX_SKIPS} still skip`, async () => {
    const reds = (n) => Array.from({ length: n }, (_, i) => `[e2e] › e2e/s${i}.spec.ts:1:1 › t${i}`);
    const routes = (n) => ({
      [LIST]: run("failure"),
      [`repos/${REPO}/actions/runs/7/jobs`]: jobs([2, "e2e (2)", "failure"]),
      [`repos/${REPO}/actions/jobs/2/logs`]: shardLog({ failed: reds(n) }),
    });
    const over = await mainReds({ api: stubApi(routes(MAX_SKIPS + 1)).api, repo: REPO });
    expect(over.tests).toEqual([]);
    expect(over.reason).toBe(`${MAX_SKIPS + 1} tests are red on main, over the cap of ${MAX_SKIPS}`);
    expect((await mainReds({ api: stubApi(routes(MAX_SKIPS)).api, repo: REPO })).tests).toHaveLength(MAX_SKIPS);
  });

  it("skips nothing with no repository", async () => {
    expect((await mainReds({ api: stubApi({}).api })).tests).toEqual([]);
  });
});

describe("output", () => {
  it("lists each skipped test in the summary and the test-list file", () => {
    const plan = { tests: ["a.spec.ts › t"], reason: "1 test", run: { id: 7, url: "https://x/runs/7", sha: "abcdef1" } };
    expect(summaryMarkdown(plan)).toContain("Skipping 1 test that failed on main's latest completed main-e2e run ([run 7](https://x/runs/7) at `abcdef1`)");
    expect(summaryMarkdown(plan)).toContain("- `a.spec.ts › t`");
    expect(testListFile(plan)).toBe("# main's reds from main-e2e run 7 (e2e/main-reds.mjs)\na.spec.ts › t\n");
  });
});
