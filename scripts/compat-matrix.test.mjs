// Unit tests of the compat matrix (#1459): scripts/compat/lib/matrix.mjs (the plan), matrix.mjs (the
// runner, with stand-in processes), lib/trend.mjs and report.mjs --trend (the table and the verdict),
// and the workflow that runs them. No dev server and no browser here.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { acquireLock, killRegisteredGroups, registerGroup, resolveFixture, unregisterGroup } from "./compat/lib/prepare.mjs";
import {
  AFFECTED_RULES,
  affectedRules,
  budgetFor,
  cellDir,
  cellId,
  findFixtures,
  loadBudgets,
  planMatrix,
  renderPlan,
  resultCellId,
  validateBudgets,
} from "./compat/lib/matrix.mjs";
import { renderTable } from "./compat/lib/result.mjs";
import { buildReport, cellWaiver, checkWaiver, flipMarker, judgeCell, sinceLastRun, TREND_HEAD } from "./compat/lib/trend.mjs";
import { crashResult, main as matrixMain, parseArgs, runProcess, UsageError } from "./compat/matrix.mjs";
import { collectChecks, collectResults, isTrendRun, parseTrendArgs, readMatrix, readRun, trendMain, unknownBudgetCells } from "./compat/report.mjs";

const PRODUCT = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "compat-matrix-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = join(tmp, `d${n++}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

/** A fixture as findFixtures returns it. */
const fixture = (
  name,
  { modes = { plugin: {}, "zero-config": {} }, deps = { vite: "8.0.0", react: "19.0.0" }, rootDeps = deps, react = "19", browsers, lockfile = true } = {},
) => ({
  name,
  dir: `/x/${name}`,
  path: `scripts/compat/test/fixtures/${name}`,
  manifest: { schemaVersion: 1, name, labels: { react }, modes, ...(browsers ? { browsers } : {}) },
  pkg: { dependencies: deps },
  rootPkg: { dependencies: rootDeps },
  lockfile,
});

/** A result.json as run.mjs writes it. */
const result = (fx, mode, over = {}) => ({
  schemaVersion: 1,
  fixture: fx,
  path: `scripts/compat/test/fixtures/${fx}`,
  labels: { react: "19" },
  mode,
  via: mode === "plugin" ? "plugin" : "proxy",
  expected: "pass",
  ticket: null,
  outcome: "pass",
  ok: true,
  reasons: [],
  timings: { install: "lockfile", installMs: 0, installCached: true, serverReadyMs: 2000, firstSelectableMs: 6000, resolutionMs: 250 },
  sources: { total: 20, exact: 20, lineOnly: 0, skipped: 0, accuracy: 1, entries: [] },
  edit: { attempted: true, success: true, fileChanged: true, pageChanged: true },
  environment: { commit: "abc1234", node: "v22", platform: "test" },
  ...over,
});
const failed = (fx, mode, over = {}) =>
  result(fx, mode, {
    outcome: "fail",
    ok: false,
    reasons: ["click-to-source 18/20 exact"],
    sources: { total: 20, exact: 18, lineOnly: 2, skipped: 0, accuracy: 0.9, entries: [] },
    log: "line one\nthe last line of the log",
    ...over,
  });

function writeResults(dir, results, { checks = [], matrix = null } = {}) {
  for (const r of results) {
    const d = join(dir, cellDir(r.fixture, r.mode, r.browser));
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "result.json"), JSON.stringify(r));
  }
  for (const c of checks) {
    const d = join(dir, "_checks", c.id.replace("/", "__"));
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "check.json"), JSON.stringify(c));
  }
  if (matrix) writeFileSync(join(dir, "matrix.json"), JSON.stringify(matrix));
  return dir;
}

describe("finding the fixtures", () => {
  const found = findFixtures(PRODUCT);

  it("finds every compat.json under a test/fixtures folder of the repo, each with at least one mode", () => {
    const onDisk = readdirSync(join(PRODUCT, "scripts", "compat", "test", "fixtures"), { withFileTypes: true }).filter(
      (e) => e.isDirectory() && existsSync(join(PRODUCT, "scripts", "compat", "test", "fixtures", e.name, "compat.json")),
    );
    expect(onDisk.length).toBeGreaterThan(5);
    for (const entry of onDisk) expect(found.map((f) => f.path)).toContain(`scripts/compat/test/fixtures/${entry.name}`);
    for (const f of found) expect(Object.keys(f.manifest.modes).length, f.name).toBeGreaterThan(0);
    expect(new Set(found.map((f) => f.name)).size).toBe(found.length);
  });

  it("looks only below test/fixtures, skips node_modules, and does not look for fixtures inside a fixture", () => {
    const root = fresh();
    const put = (rel, manifest) => {
      mkdirSync(join(root, rel), { recursive: true });
      writeFileSync(join(root, rel, "compat.json"), JSON.stringify(manifest));
      writeFileSync(join(root, rel, "package.json"), "{}");
    };
    put("packages/a/test/fixtures/compat/one", { name: "one", modes: { plugin: {} } });
    put("packages/a/test/fixtures/compat/one/nested/test/fixtures/inner", { name: "inner", modes: { plugin: {} } });
    put("scripts/compat/test/fixtures/two", { name: "two", modes: { "zero-config": {} } });
    put("examples/app", { name: "not-a-fixture", modes: { plugin: {} } });
    put("node_modules/pkg/test/fixtures/three", { name: "three", modes: { plugin: {} } });
    expect(findFixtures(root).map((f) => f.name)).toEqual(["one", "two"]);
    expect(findFixtures(root)[0].path).toBe("packages/a/test/fixtures/compat/one");
  });

  it("stops on a manifest that is not JSON and on two fixtures with one name, instead of leaving a fixture out", () => {
    const broken = fresh();
    mkdirSync(join(broken, "test/fixtures/bad"), { recursive: true });
    writeFileSync(join(broken, "test/fixtures/bad/compat.json"), "{ not json");
    expect(() => findFixtures(broken)).toThrow(/test\/fixtures\/bad\/compat\.json is not valid JSON/);
    const twice = fresh();
    for (const dir of ["a/test/fixtures/same", "b/test/fixtures/same"]) {
      mkdirSync(join(twice, dir), { recursive: true });
      writeFileSync(join(twice, dir, "compat.json"), JSON.stringify({ name: "same", modes: { plugin: {} } }));
    }
    expect(() => findFixtures(twice)).toThrow(/two fixtures are named "same"/);
  });
});

describe("the plan", () => {
  const fixtures = [
    fixture("next-app", { deps: { next: "15.0.0", react: "19.0.0" } }),
    fixture("vite-app", { browsers: ["chromium", "webkit"] }),
    fixture("webpack-app", { modes: { "zero-config": { expected: "fail", ticket: 1530 } }, deps: { webpack: "5.0.0" }, react: "18" }),
    fixture("workspace-app", { lockfile: false }),
  ];

  it("has a cell per fixture, declared mode and listed browser, and Chromium when a fixture lists none", () => {
    const plan = planMatrix({ fixtures, root: PRODUCT });
    expect(plan.cells.map((c) => c.id)).toEqual([
      "next-app/plugin/chromium",
      "next-app/zero-config/chromium",
      "vite-app/plugin/chromium",
      "vite-app/plugin/webkit",
      "vite-app/zero-config/chromium",
      "vite-app/zero-config/webkit",
      "webpack-app/zero-config/chromium",
      "workspace-app/plugin/chromium",
      "workspace-app/zero-config/chromium",
    ]);
    expect(plan.full).toBe(true);
    expect(plan.cells.every((c) => c.required)).toBe(true);
    expect(plan.cells.find((c) => c.id === "webpack-app/zero-config/chromium")).toMatchObject({
      expected: "fail",
      ticket: 1530,
      react: "18",
      via: "proxy",
      framework: "other",
    });
  });

  it("runs a browser a fixture does not list when asked to, without requiring it", () => {
    const plan = planMatrix({ fixtures: [fixtures[0]], browsers: ["firefox"], root: PRODUCT });
    expect(plan.cells.map((c) => [c.id, c.required])).toEqual([
      ["next-app/plugin/chromium", true],
      ["next-app/plugin/firefox", false],
      ["next-app/zero-config/chromium", true],
      ["next-app/zero-config/firefox", false],
    ]);
  });

  it("adds the standalone check for lockfile fixtures with a plugin mode on Next or Vite, and no other", () => {
    const plan = planMatrix({ fixtures, root: PRODUCT });
    // And the render-diff check (#225) for the fixture that lists WebKit.
    expect(plan.checks.map((c) => c.id)).toEqual(["next-app/standalone", "vite-app/standalone", "vite-app/render-diff"]);
    expect(plan.checks[0].run).toEqual(["scripts/compat/standalone.mjs", "scripts/compat/test/fixtures/next-app", "--mode", "plugin"]);
    // A monorepo fixture: the workspace root names neither, but standalone.mjs starts the app the manifest names (#1720).
    const monorepo = fixture("mono", { rootDeps: { typescript: "5.0.0" } });
    expect(planMatrix({ fixtures: [monorepo], root: PRODUCT }).checks.map((c) => c.id)).toEqual(["mono/standalone"]);
    expect(planMatrix({ fixtures: [monorepo], root: PRODUCT }).cells.map((c) => c.framework)).toEqual(["vite", "vite"]);
    // An app on neither still gets none.
    expect(planMatrix({ fixtures: [fixture("cra", { deps: { "react-scripts": "5.0.1" } })], root: PRODUCT }).checks).toEqual([]);
  });

  it("lets budgets.json say that a standalone check is not required, and names an entry that is about no check", () => {
    const budgets = {
      schemaVersion: 1,
      checks: [
        { id: "next-app/standalone", required: false },
        { id: "webpack-app/standalone", required: false },
        { id: "typo", required: true },
      ],
    };
    expect(validateBudgets(budgets)).toEqual([]);
    const plan = planMatrix({ fixtures, budgets, root: PRODUCT });
    expect(plan.checks.map((c) => [c.id, c.required])).toEqual([
      ["next-app/standalone", false],
      ["vite-app/standalone", true],
      ["vite-app/render-diff", true],
    ]);
    expect(plan.unknownOverrides).toEqual(["webpack-app/standalone", "typo"]);
    expect(planMatrix({ fixtures, root: PRODUCT }).unknownOverrides).toEqual([]);
    // Without `required` such an entry is an unfinished check, not an override.
    expect(validateBudgets({ schemaVersion: 1, checks: [{ id: "next-app/standalone" }] }).join("\n")).toMatch(/run must be a list/);
  });

  it("adds the checks of budgets.json, and says so when a check's script or fixture is not on the checkout", () => {
    const budgets = {
      schemaVersion: 1,
      checks: [
        { id: "next-app/turbopack", run: ["scripts/compat/follow-init.mjs", "next-app", "--bundler", "turbopack"], fixtures: ["next-app"] },
        { id: "later", run: ["scripts/compat/not-written-yet.mjs"], fixtures: ["vite-app"] },
        { id: "gone", run: ["scripts/compat/follow-init.mjs", "nowhere"], fixtures: ["nowhere"], required: false },
      ],
    };
    const checks = planMatrix({ fixtures, budgets, root: PRODUCT }).checks;
    expect(checks.find((c) => c.id === "next-app/turbopack")).toMatchObject({ kind: "check", required: true });
    expect(checks.find((c) => c.id === "next-app/turbopack").skip).toBeUndefined();
    expect(checks.find((c) => c.id === "later").skip).toMatch(/not-written-yet\.mjs is not on this checkout/);
    expect(checks.find((c) => c.id === "gone")).toMatchObject({ required: false, skip: expect.stringMatching(/fixture nowhere is not on this checkout/) });
  });

  it("keeps only the named fixtures, with * for anything, and refuses a name that matches nothing", () => {
    const plan = planMatrix({ fixtures, only: ["vite-*"], root: PRODUCT });
    expect(new Set(plan.cells.map((c) => c.fixture))).toEqual(new Set(["vite-app"]));
    expect(plan.checks.map((c) => c.id)).toEqual(["vite-app/standalone", "vite-app/render-diff"]);
    expect(plan.full).toBe(false);
    expect(() => planMatrix({ fixtures, only: ["vite-app", "typo"], root: PRODUCT })).toThrow(/no fixture matches "typo"/);
  });

  it("maps a PR's changed paths to the cells they affect", () => {
    const ids = (paths) => planMatrix({ fixtures, changedPaths: paths, root: PRODUCT });
    const proxy = ids(["packages/cli/src/proxy/inject.ts", "README.md"]);
    expect(proxy.cells.every((c) => c.via === "proxy")).toBe(true);
    expect(proxy.cells.length).toBe(5);
    // The render-diff check shoots the app through the proxy: a proxy change re-runs it.
    expect(proxy.checks.map((c) => c.id)).toEqual(["vite-app/render-diff"]);
    const lookup = ids(["packages/vite-plugin/src/overlay/runtime-source/react19/stack.ts"]);
    expect(lookup.cells.map((c) => c.id)).toEqual(proxy.cells.map((c) => c.id));
    // The runtime source lives in @inspa/overlay since #140: its new path runs the same cells and checks.
    const moved = ids(["packages/overlay/src/runtime-source/react19/stack.ts"]);
    expect(moved.cells.map((c) => c.id)).toEqual(lookup.cells.map((c) => c.id));
    expect(moved.checks.map((c) => c.id)).toEqual(lookup.checks.map((c) => c.id));
    expect(affectedRules(["packages/overlay/src/runtime-source/react19/stack.ts"]).map((r) => r.name)).toEqual(["the runtime source lookup"]);
    // The rest of the overlay is not the lookup.
    expect(affectedRules(["packages/overlay/src/measure.ts"])).toEqual([]);
    const next = ids(["packages/next/src/index.ts"]);
    expect(next.cells.map((c) => c.id)).toEqual(["next-app/plugin/chromium", "next-app/zero-config/chromium"]);
    expect(next.checks.map((c) => c.id)).toEqual(["next-app/standalone"]);
    expect(ids(["scripts/compat/lib/measure.mjs"]).full).toBe(true);
    const none = ids(["packages/ui/src/App.tsx", ""]);
    expect(none.cells).toEqual([]);
    expect(none.checks).toEqual([]);
    expect(none.notes.join(" ")).toMatch(/no fixture is affected/);
    expect(affectedRules(["packages\\next\\x.ts"]).map((r) => r.name)).toEqual(["the Next package"]);
    expect(AFFECTED_RULES.length).toBeGreaterThanOrEqual(4);
  });

  it("prints the plan as a table with each cell's budget and each check's command", () => {
    const text = renderPlan(planMatrix({ fixtures, budgets: { schemaVersion: 1, defaults: { firstSelectableMs: 45000 } }, root: PRODUCT }), {
      defaults: { firstSelectableMs: 45000 },
    });
    expect(text).toMatch(/\| next-app\/plugin\/chromium +\| 19 +\| pass +\| yes +\| 45s/);
    expect(text).toMatch(/\| webpack-app\/zero-config\/chromium +\| 18 +\| fail \(#1530\) +\| yes +\| -/);
    expect(text).toContain("- check vite-app/standalone: node scripts/compat/standalone.mjs scripts/compat/test/fixtures/vite-app --mode plugin");
    expect(text).toMatch(/9 cell\(s\), 3 check\(s\), the full matrix/);
  });
});

describe("budgets.json", () => {
  it("accepts budgets per default, per fixture/mode and per browser, and a later one wins", () => {
    const cfg = {
      schemaVersion: 1,
      defaults: { firstSelectableMs: 60000, accuracy: 1 },
      cells: { "a/plugin": { firstSelectableMs: 30000 }, "a/plugin/webkit": { required: false } },
    };
    expect(validateBudgets(cfg)).toEqual([]);
    expect(budgetFor(cfg, "b/plugin/chromium")).toEqual({ firstSelectableMs: 60000, accuracy: 1 });
    expect(budgetFor(cfg, "a/plugin/chromium")).toEqual({ firstSelectableMs: 30000, accuracy: 1 });
    expect(budgetFor(cfg, "a/plugin/webkit")).toEqual({ firstSelectableMs: 30000, accuracy: 1, required: false });
    expect(budgetFor(undefined, "a/plugin/chromium")).toEqual({});
  });

  it("names every problem: unknown keys, a cell that is not fixture/mode, numbers out of range", () => {
    const errors = validateBudgets({
      schemaVersion: 2,
      extra: 1,
      defaults: { firstSelectableMs: -1, accuracy: 2, required: "yes" },
      cells: { "a/sideways": {}, "a/plugin/opera": {}, "a/plugin": { speed: 1 } },
    });
    expect(errors.join("\n")).toMatch(/schemaVersion must be 1/);
    expect(errors.join("\n")).toMatch(/unknown key "extra"/);
    expect(errors.join("\n")).toMatch(/defaults\.firstSelectableMs must be a number of milliseconds/);
    expect(errors.join("\n")).toMatch(/defaults\.accuracy must be a share between 0 and 1/);
    expect(errors.join("\n")).toMatch(/defaults\.required must be true or false/);
    expect(errors.join("\n")).toMatch(/cells\["a\/sideways"\]: a cell is fixture\/mode/);
    expect(errors.join("\n")).toMatch(/cells\["a\/plugin\/opera"\]/);
    expect(errors.join("\n")).toMatch(/cells\["a\/plugin"\]: unknown key "speed"/);
    expect(validateBudgets([])).toEqual(["budgets.json must be a JSON object"]);
  });

  it("lets a check run only a script of the harness, on fixtures it names", () => {
    const check = (over) =>
      validateBudgets({ schemaVersion: 1, checks: [{ id: "x/y", run: ["scripts/compat/standalone.mjs", "x"], fixtures: ["x"], ...over }] });
    expect(check({})).toEqual([]);
    for (const script of ["../outside.mjs", "/bin/sh", "scripts/compat/../../evil.mjs", "scripts/release.mjs", "scripts/compat/lib/x.mjs", "node"])
      expect(check({ run: [script] }).join("\n"), script).toMatch(/must start with a script of the harness/);
    expect(check({ run: [] }).join("\n")).toMatch(/run must be a list/);
    expect(check({ fixtures: [] }).join("\n")).toMatch(/fixtures must name the fixture/);
    expect(check({ id: "A B" }).join("\n")).toMatch(/id must be lower-case/);
    expect(
      validateBudgets({
        schemaVersion: 1,
        checks: [
          { id: "a", run: ["scripts/compat/run.mjs"], fixtures: ["x"] },
          { id: "a", run: ["scripts/compat/run.mjs"], fixtures: ["x"] },
        ],
      }).join("\n"),
    ).toMatch(/"a" is used twice/);
  });

  it("the committed budgets.json is valid, names only cells the fixtures have, and its checks are scripts of the harness", () => {
    const budgets = loadBudgets();
    const plan = planMatrix({ fixtures: findFixtures(PRODUCT), budgets, root: PRODUCT });
    expect(unknownBudgetCells(budgets, plan)).toEqual([]);
    expect(plan.unknownOverrides).toEqual([]);
    expect(budgets.defaults.firstSelectableMs).toBeGreaterThan(0);
    // Whatever is switched off says why, with a ticket.
    for (const [key, b] of Object.entries(budgets.cells ?? {})) if (b.required === false) expect(b.$comment, key).toMatch(/#\d+/);
    for (const c of budgets.checks ?? []) if (c.required === false) expect(c.$comment, c.id).toMatch(/#\d+/);
    expect(unknownBudgetCells({ cells: { "no-such-fixture/plugin": {}, [`${plan.cells[0].fixture}/${plan.cells[0].mode}/webkit`]: {} } }, plan).length).toBe(
      plan.cells.some((c) => c.id === `${plan.cells[0].fixture}/${plan.cells[0].mode}/webkit`) ? 1 : 2,
    );
  });

  it("a missing budgets.json is an empty one; a broken one says what is wrong", () => {
    expect(loadBudgets(join(tmp, "nowhere.json"))).toEqual({ schemaVersion: 1 });
    const file = join(fresh(), "budgets.json");
    writeFileSync(file, "{");
    expect(() => loadBudgets(file)).toThrow(/is not valid JSON/);
    writeFileSync(file, JSON.stringify({ schemaVersion: 1, cells: { nope: {} } }));
    expect(() => loadBudgets(file)).toThrow(/is invalid:\n {2}- cells\["nope"\]/);
  });
});

describe("judging a cell against its budget", () => {
  it("passes a pass inside its budget and regresses one that is slower or less exact", () => {
    expect(judgeCell(result("a", "plugin"), { firstSelectableMs: 9000, accuracy: 1 })).toEqual({ status: "pass", required: true, problems: [] });
    const slow = judgeCell(result("a", "plugin", { timings: { firstSelectableMs: 9100 } }), { firstSelectableMs: 9000 });
    expect(slow.status).toBe("regressed");
    expect(slow.problems).toEqual(["first selectable after 9.1s, over the 9.0s budget"]);
    expect(judgeCell(result("a", "plugin", { sources: { total: 20, exact: 19, accuracy: 0.95 } }), { accuracy: 1 }).problems[0]).toMatch(
      /click-to-source 19 of 20, under the budget of 100%/,
    );
    expect(judgeCell(result("a", "plugin"), {})).toMatchObject({ status: "pass" });
  });

  it("regresses a fail, a crash and a cell with no result, with the run's own reasons", () => {
    expect(judgeCell(failed("a", "plugin"), {})).toEqual({ status: "regressed", required: true, problems: ["click-to-source 18/20 exact"] });
    expect(judgeCell(result("a", "plugin", { outcome: "crash", ok: false, reasons: ["the run did not finish in 600s and was stopped"] }), {}).problems).toEqual(
      ["the run did not finish in 600s and was stopped"],
    );
    expect(judgeCell(undefined, {})).toMatchObject({ status: "not-run", required: true });
  });

  it("does not measure an expected failure, and reports one that passes without calling it a regression", () => {
    expect(
      judgeCell(result("a", "zero-config", { outcome: "expected-fail", expected: "fail", ticket: 1530, timings: { firstSelectableMs: 999999 } }), {
        firstSelectableMs: 1,
      }),
    ).toMatchObject({ status: "expected-fail", problems: [] });
    expect(judgeCell(result("a", "zero-config", { outcome: "unexpected-pass", ok: false, expected: "fail", ticket: 1530 }), {})).toMatchObject({
      status: "unexpected-pass",
      problems: [],
    });
  });

  it("a cell is not required when the report's budgets say so, or the fixture does not list its browser; the plan's own `required` does not count", () => {
    expect(judgeCell(failed("a", "plugin"), { required: false }).required).toBe(false);
    expect(judgeCell(failed("a", "plugin", { required: false }), {}).required).toBe(false);
    expect(judgeCell(failed("a", "plugin"), {}, { listed: false }).required).toBe(false);
    // A plan made on a PR's checkout with its own budgets.json cannot excuse a cell from main's judge.
    expect(judgeCell(failed("a", "plugin"), {}, { listed: true, required: false }).required).toBe(true);
  });

  it("fails a pass that is many times slower than the last run, above a floor, and nothing else", () => {
    const budget = { maxSlowdown: 5, slowdownFloorMs: 30000 };
    const before = result("a", "plugin", { timings: { firstSelectableMs: 3300 } });
    const at = (ms) => judgeCell(result("a", "plugin", { timings: { firstSelectableMs: ms } }), budget, null, before);
    expect(at(89000).problems).toEqual(["first selectable after 89.0s, 27.0 times the last run's 3.3s (budget: 5 times, above 30.0s)"]);
    expect(at(25000).status).toBe("pass"); // 7.6 times, but under the floor: a busy machine, not a regression
    expect(at(16000).status).toBe("pass");
    expect(judgeCell(result("a", "plugin", { timings: { firstSelectableMs: 89000 } }), budget, null, failed("a", "plugin")).status).toBe("pass"); // nothing to compare with
    expect(judgeCell(result("a", "plugin", { timings: { firstSelectableMs: 89000 } }), budget, null, null).status).toBe("pass");
    expect(judgeCell(result("a", "plugin", { timings: { firstSelectableMs: 89000 } }), {}, null, before).status).toBe("pass");
  });
});

describe("since the last run", () => {
  it("says what changed in a few words", () => {
    const before = result("a", "plugin");
    expect(sinceLastRun(result("a", "plugin"), before)).toBe("+0.0s");
    expect(sinceLastRun(result("a", "plugin", { timings: { firstSelectableMs: 7300 } }), before)).toBe("+1.3s");
    expect(sinceLastRun(result("a", "plugin", { timings: { firstSelectableMs: 4500 } }), before)).toBe("-1.5s");
    expect(sinceLastRun(result("a", "plugin", { timings: { firstSelectableMs: 5970 } }), before)).toBe("+0.0s");
    expect(sinceLastRun(failed("a", "plugin", { edit: { attempted: true, success: false } }), before)).toBe(
      "pass → fail; +0.0s; 20 of 20 → 18 of 20; edit yes → no",
    );
    expect(
      sinceLastRun(
        result("a", "plugin", { outcome: "crash", timings: { firstSelectableMs: null }, sources: { total: 0 }, edit: { attempted: false } }),
        before,
      ),
    ).toBe("pass → crash; first selectable 6.0s → -; 20 of 20 → -; edit yes → not tried");
    expect(sinceLastRun(result("a", "plugin"), undefined)).toBe("new");
    expect(sinceLastRun(result("a", "plugin"), undefined, { hadPreviousRun: false })).toBe("no previous run");
    expect(sinceLastRun(undefined, before)).toBe("was pass");
  });
});

describe("the report", () => {
  const head = (markdown) =>
    markdown
      .split("\n")[0]
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);

  it("is one table: fixture, React version, mode, browser, first-selectable time, accuracy, direct edit, outcome, change", () => {
    const report = buildReport({
      results: [
        result("vite-react19", "plugin"),
        result("vite-react19", "zero-config", { browser: "webkit", required: true, timings: { firstSelectableMs: 8200 } }),
        result("next-app-client", "zero-config", { sources: { total: 20, exact: 17, refused: 3, accuracy: 1 } }),
      ],
      previous: [result("vite-react19", "plugin", { timings: { firstSelectableMs: 5000 } })],
    });
    expect(head(report.markdown)).toEqual(TREND_HEAD);
    expect(TREND_HEAD).toEqual(
      expect.arrayContaining(["Fixture", "React", "Mode", "Browser", "First selectable", "Accuracy", "Direct edit", "Since last run"]),
    );
    expect(report.markdown).toMatch(/\| vite-react19 +\| 19 +\| plugin +\| chromium +\| 6\.0s +\| 20 of 20 +\| yes +\| pass +\| \+1\.0s/);
    expect(report.markdown).toMatch(/\| vite-react19 +\| 19 +\| zero-config +\| webkit +\| 8\.2s +\| 20 of 20 +\| yes +\| pass +\| new/);
    expect(report.markdown).toMatch(/\| next-app-client +\| 19 +\| zero-config +\| chromium +\| 6\.0s +\| 17 of 20 \+ 3 refused/);
    expect(report.ok).toBe(true);
    expect(report.markdown).toMatch(/No required cell regressed \(3 cell\(s\), 0 check\(s\)\)/);
  });

  it("fails on a required cell that regressed past its budget, and names it with its reason", () => {
    const report = buildReport({
      results: [result("a", "plugin", { timings: { firstSelectableMs: 70000 } }), failed("b", "zero-config"), result("c", "plugin")],
      previous: [result("a", "plugin"), result("b", "zero-config"), result("c", "plugin")],
      budgets: { schemaVersion: 1, defaults: { firstSelectableMs: 60000 } },
    });
    expect(report.ok).toBe(false);
    expect(report.regressions.map((r) => r.id)).toEqual(["a/plugin/chromium", "b/zero-config/chromium"]);
    expect(report.markdown).toMatch(/\*\*2 required cell\(s\) or check\(s\) regressed:\*\*/);
    expect(report.markdown).toContain("- `a/plugin/chromium`: first selectable after 70.0s, over the 60.0s budget");
    expect(report.markdown).toContain("- `b/zero-config/chromium`: click-to-source 18/20 exact");
    expect(report.markdown).toMatch(/\| a +\| 19 +\| plugin +\| chromium +\| 70\.0s +\| 20 of 20 +\| yes +\| pass, over budget +\| \+64\.0s/);
    expect(report.markdown).toMatch(/\| b .*\| fail +\| pass → fail; \+0\.0s; 20 of 20 → 18 of 20/);
    expect(report.regressions[1].log).toMatch(/the last line of the log/);
  });

  it("reports an expected failure that now passes so its mark can come off, and does not fail the run for it", () => {
    const report = buildReport({
      results: [
        result("cra", "zero-config", { outcome: "unexpected-pass", ok: false, expected: "fail", ticket: 1614 }),
        result("wp", "zero-config", { outcome: "expected-fail", expected: "fail", ticket: 1530, sources: { total: 20, exact: 0, accuracy: 0 } }),
      ],
      previous: [result("cra", "zero-config", { outcome: "expected-fail", expected: "fail", ticket: 1614 })],
    });
    expect(report.ok).toBe(true);
    expect(report.unexpectedPasses).toEqual([{ id: "cra/zero-config/chromium", ticket: 1614, path: "scripts/compat/test/fixtures/cra", mode: "zero-config" }]);
    expect(report.markdown).toMatch(/Expected failures that now pass/);
    expect(report.markdown).toContain("- `cra/zero-config/chromium` (#1614): `scripts/compat/test/fixtures/cra/compat.json`, `modes.zero-config`");
    expect(report.markdown).toMatch(/\| cra .*\| unexpected-pass \(#1614\) +\| expected-fail → unexpected-pass/);
    expect(report.markdown).toMatch(/\| wp .*\| expected-fail \(#1530\)/);
    expect(flipMarker(report.unexpectedPasses)).toBe("<!-- compat-flip: cra/zero-config/chromium -->");
  });

  it("says so when there is no previous run, in every row", () => {
    const report = buildReport({ results: [result("a", "plugin"), failed("b", "plugin")], previous: [] });
    expect(report.rows.map((r) => r.since)).toEqual(["no previous run", "no previous run"]);
    expect(report.ok).toBe(false);
  });

  it("has a row for a fixture that crashed and for a planned cell that never ran, and both fail a required cell", () => {
    const cell = {
      id: "a/plugin/chromium",
      fixture: "a",
      mode: "plugin",
      browser: "chromium",
      path: "p/a",
      expected: "pass",
      ticket: null,
      listed: true,
      required: true,
      react: "18",
      via: "plugin",
    };
    const crashed = crashResult(cell, {
      reason: "the run did not finish in 600s and was stopped",
      startedAt: "2026-11-16T00:00:00Z",
      durationMs: 600000,
      log: "stuck here",
      labels: { react: "18" },
    });
    const report = buildReport({
      results: [crashed],
      previous: [result("a", "plugin"), result("b", "plugin")],
      plan: {
        cells: [
          cell,
          { ...cell, id: "b/plugin/chromium", fixture: "b", react: "19" },
          { ...cell, id: "b/zero-config/webkit", fixture: "b", mode: "zero-config", browser: "webkit", listed: false, required: false },
        ],
        checks: [],
      },
    });
    expect(report.markdown).toMatch(/\| a +\| 18 +\| plugin +\| chromium +\| - +\| - +\| not tried +\| crash +\| pass → crash/);
    expect(report.markdown).toMatch(/\| b +\| 19 +\| plugin +\| chromium +\| - +\| - +\| - +\| not run +\| was pass/);
    expect(report.regressions.map((r) => r.id)).toEqual(["a/plugin/chromium", "b/plugin/chromium"]);
    expect(report.regressions[0].problems).toEqual(["the run did not finish in 600s and was stopped"]);
    expect(report.notRequired.map((r) => r.id)).toEqual(["b/zero-config/webkit"]);
    expect(report.markdown).toMatch(/Not required, so they fail nothing:\n- `b\/zero-config\/webkit`/);
    // The crash result is a result like any other: the per-run table can print it too.
    expect(renderTable([crashed])).toMatch(/\| a +\| plugin \(plugin\) +\| - +\| - +\| - +\| not tried +\| crash/);
  });

  it("lists the checks, fails on a required one that differs or did not run, and not on a skipped or optional one", () => {
    const check = (id, over = {}) => ({ id, kind: "standalone", ok: true, skipped: null, exitCode: 0, timedOut: false, required: true, tail: "", ...over });
    const report = buildReport({
      results: [result("a", "plugin")],
      checks: [
        check("a/standalone", { ok: false, exitCode: 1, tail: "the page differs" }),
        check("b/standalone", { required: false }),
        check("later", { ok: false, skipped: "scripts/compat/later.mjs is not on this checkout", exitCode: null }),
        check("optional", { ok: false, exitCode: 1 }),
      ],
      previousChecks: [check("a/standalone"), check("b/standalone")],
      previous: [result("a", "plugin")],
      plan: {
        cells: [],
        checks: [
          { id: "a/standalone", required: false },
          { id: "never-ran", required: true },
        ],
      },
      budgets: { schemaVersion: 1, checks: [{ id: "optional", required: false, $comment: "#42" }] },
    });
    expect(report.markdown).toMatch(/\| a\/standalone +\| FAILED \(exit 1\) +\| ok → failed/);
    expect(report.markdown).toMatch(/\| b\/standalone +\| ok +\| same/);
    expect(report.markdown).toMatch(/\| later +\| skipped: scripts\/compat\/later\.mjs is not on this checkout +\| new/);
    expect(report.markdown).toMatch(/\| never-ran +\| not run/);
    expect(report.markdown).toMatch(/\| optional +\| FAILED \(exit 1\) \(not required\)/);
    expect(report.regressions.map((r) => r.id)).toEqual(["a/standalone", "never-ran"]);
    expect(report.notRequired.map((r) => r.id)).toEqual(["optional"]);
    expect(report.regressions[0].log).toBe("the page differs");
    // budgets.json has the last word on a check too, also over results recorded before it said so.
    const waived = buildReport({
      results: [],
      checks: [check("a/standalone", { ok: false, exitCode: 1 })],
      budgets: { schemaVersion: 1, checks: [{ id: "a/standalone", required: false }] },
    });
    expect(waived.ok).toBe(true);
    expect(waived.notRequired.map((r) => r.id)).toEqual(["a/standalone"]);
  });

  it("knows the cell of a result made before browsers existed", () => {
    expect(resultCellId(result("a", "plugin"))).toBe("a/plugin/chromium");
    expect(resultCellId(result("a", "plugin", { browser: "webkit" }))).toBe(cellId("a", "plugin", "webkit"));
    expect(cellDir("a", "plugin")).toBe(join("a", "plugin"));
    expect(cellDir("a", "plugin", "webkit")).toBe(join("a", "plugin.webkit"));
  });
});

describe("report.mjs --trend", () => {
  const io = () => {
    const lines = { out: [], err: [] };
    return { lines, out: (t) => lines.out.push(t), err: (t) => lines.err.push(t), root: PRODUCT };
  };
  const budgetsFile = (cfg) => {
    const file = join(fresh(), "budgets.json");
    writeFileSync(file, JSON.stringify({ schemaVersion: 1, ...cfg }));
    return file;
  };

  it("is asked for by its own flags; without them report.mjs is the table it always was", () => {
    expect(isTrendRun(["some/dir"])).toBe(false);
    expect(isTrendRun([])).toBe(false);
    for (const flag of ["--trend", "--dry-run", "--previous", "--budgets", "--summary", "--regressions", "--flips", "--issues", "--gate", "--history"])
      expect(isTrendRun(["dir", flag]), flag).toBe(true);
    expect(parseTrendArgs(["d", "--trend", "--previous", "p", "--budgets", "b", "--summary", "s", "--regressions", "r", "--flips", "f"])).toEqual({
      dir: "d",
      previous: "p",
      budgets: "b",
      summary: "s",
      regressions: "r",
      flips: "f",
      issues: null,
      gate: null,
      history: null,
      dryRun: false,
    });
    expect(parseTrendArgs(["d", "--issues", "i.json", "--gate", "g.md"])).toMatchObject({ issues: "i.json", gate: "g.md" });
    expect(parseTrendArgs(["d", "--history", "h.json"])).toMatchObject({ history: "h.json" });
    expect(() => parseTrendArgs(["--previous"])).toThrow(/--previous needs a value/);
    expect(() => parseTrendArgs(["--nope"])).toThrow(/unknown option --nope/);
    expect(() => parseTrendArgs(["a", "b"])).toThrow(/one results folder/);
  });

  it("exits 0 with the table and writes the summary when nothing regressed; no regressions or flips file", () => {
    const dir = writeResults(fresh(), [result("a", "plugin"), result("a", "zero-config")]);
    const prev = writeResults(fresh(), [result("a", "plugin", { timings: { firstSelectableMs: 5500 } })]);
    const files = fresh();
    const t = io();
    const code = trendMain(
      [
        dir,
        "--previous",
        prev,
        "--budgets",
        budgetsFile({}),
        "--summary",
        join(files, "summary.md"),
        "--regressions",
        join(files, "regressions.md"),
        "--flips",
        join(files, "flips.md"),
      ],
      t,
    );
    expect(code).toBe(0);
    expect(t.lines.out.join("\n")).toMatch(/\| a +\| 19 +\| plugin +\| chromium +\| 6\.0s +\| 20 of 20 +\| yes +\| pass +\| \+0\.5s/);
    expect(readFileSync(join(files, "summary.md"), "utf8")).toMatch(
      /^## Compat matrix at `abc1234`: no required cell regressed\n\nCompared with: the previous run \(1 cell\(s\), 0 check\(s\)\)\. {2}\n\n\| Fixture/,
    );
    expect(existsSync(join(files, "regressions.md"))).toBe(false);
    expect(existsSync(join(files, "flips.md"))).toBe(false);
  });

  it("exits 1 when a required cell regressed, and writes the issue text with the end of its log", () => {
    const dir = writeResults(
      fresh(),
      [failed("a", "plugin"), result("b", "plugin", { outcome: "unexpected-pass", ok: false, expected: "fail", ticket: 1614 })],
      {
        matrix: {
          schemaVersion: 1,
          full: false,
          notes: ["affected by a change to the proxy"],
          stopped: null,
          environment: { commit: "fedcba9" },
          plan: { cells: [], checks: [] },
        },
      },
    );
    const files = fresh();
    const t = io();
    const code = trendMain(
      [
        dir,
        "--trend",
        "--budgets",
        budgetsFile({}),
        "--summary",
        join(files, "summary.md"),
        "--regressions",
        join(files, "regressions.md"),
        "--flips",
        join(files, "flips.md"),
      ],
      t,
    );
    expect(code).toBe(1);
    const issue = readFileSync(join(files, "regressions.md"), "utf8");
    expect(issue).toContain("- `a/plugin/chromium`: click-to-source 18/20 exact");
    expect(issue).toMatch(/<details><summary>a\/plugin\/chromium: the end of its output<\/summary>\n\n```\nline one\nthe last line of the log\n```/);
    expect(issue).toContain("- affected by a change to the proxy");
    expect(issue).toContain("- a part of the matrix, not all of it");
    expect(readFileSync(join(files, "summary.md"), "utf8")).toMatch(/^## Compat matrix at `fedcba9`: 1 regressed/);
    const flips = readFileSync(join(files, "flips.md"), "utf8");
    expect(flips.split("\n")[0]).toBe("<!-- compat-flip: b/plugin/chromium -->");
    expect(flips).toContain("- `b/plugin/chromium` (#1614): `scripts/compat/test/fixtures/b/compat.json`, `modes.plugin`");
    expect(t.lines.out.join("\n")).toMatch(/no previous run/);
  });

  it("a budget of one cell decides: the same result passes under the default and fails under its own", () => {
    const dir = writeResults(fresh(), [result("a", "plugin", { timings: { firstSelectableMs: 20000 } })]);
    expect(trendMain([dir, "--budgets", budgetsFile({ defaults: { firstSelectableMs: 60000 } })], io())).toBe(0);
    expect(
      trendMain([dir, "--budgets", budgetsFile({ defaults: { firstSelectableMs: 60000 }, cells: { "a/plugin": { firstSelectableMs: 15000 } } })], io()),
    ).toBe(1);
    expect(
      trendMain(
        [dir, "--budgets", budgetsFile({ defaults: { firstSelectableMs: 60000 }, cells: { "a/plugin": { firstSelectableMs: 15000, required: false } } })],
        io(),
      ),
    ).toBe(0);
  });

  it("counts a planned cell the matrix never reached, and says why the matrix stopped", () => {
    const cell = { id: "a/plugin/chromium", fixture: "a", mode: "plugin", browser: "chromium", path: "p/a", expected: "pass", required: true, react: "19" };
    const dir = writeResults(fresh(), [], {
      matrix: {
        schemaVersion: 1,
        full: true,
        notes: [],
        stopped: "the time budget of 120 min ran out before a/plugin/chromium",
        environment: { commit: "abc1234" },
        plan: { cells: [cell], checks: [] },
      },
    });
    const t = io();
    expect(trendMain([dir, "--trend", "--budgets", budgetsFile({})], t)).toBe(1);
    expect(t.lines.out.join("\n")).toMatch(/\| a .*\| not run/);
    expect(t.lines.out.join("\n")).toContain("- the time budget of 120 min ran out before a/plugin/chromium");
    expect(readMatrix(dir).full).toBe(true);
    expect(readMatrix(fresh())).toBeNull();
  });

  it("exits 2 with a sentence for nothing to report, an unreadable budgets file and a bad option", () => {
    const t = io();
    expect(trendMain([fresh(), "--trend", "--budgets", budgetsFile({})], t)).toBe(2);
    expect(t.lines.err.join("\n")).toMatch(/no result\.json and no matrix\.json under/);
    const bad = join(fresh(), "budgets.json");
    writeFileSync(bad, JSON.stringify({ schemaVersion: 1, cells: { x: {} } }));
    const t2 = io();
    expect(trendMain([fresh(), "--budgets", bad], t2)).toBe(2);
    expect(t2.lines.err.join("\n")).toMatch(/is invalid/);
    expect(trendMain(["--trend", "--wat"], io())).toBe(2);
  });

  it("--dry-run prints the plan of the real fixtures and writes nothing; it refuses a budget for a cell that does not exist", () => {
    const dir = fresh();
    const files = fresh();
    const t = io();
    expect(trendMain([dir, "--dry-run", "--summary", join(files, "summary.md"), "--regressions", join(files, "r.md"), "--flips", join(files, "f.md")], t)).toBe(
      0,
    );
    const text = t.lines.out.join("\n");
    expect(text).toMatch(/\| vite-react19\/zero-config\/chromium +\| 19 +\| pass +\| yes/);
    expect(text).toMatch(/- check vite-react19\/standalone: node scripts\/compat\/standalone\.mjs scripts\/compat\/test\/fixtures\/vite-react19 --mode plugin/);
    expect(text).toMatch(/the full matrix/);
    expect(text).toMatch(/dry run: nothing was started and nothing was written/);
    expect(readdirSync(files)).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
    const t2 = io();
    expect(trendMain([dir, "--dry-run", "--budgets", budgetsFile({ cells: { "no-such-fixture/plugin": { required: false } } })], t2)).toBe(2);
    expect(t2.lines.err.join("\n")).toMatch(/names 1 cell\(s\) that no fixture has: no-such-fixture\/plugin/);
    const t3 = io();
    expect(trendMain([dir, "--dry-run", "--budgets", budgetsFile({ checks: [{ id: "no-such-fixture/standalone", required: false }] })], t3)).toBe(2);
    expect(t3.lines.err.join("\n")).toMatch(/sets `required` for 1 check\(s\) the harness does not have: no-such-fixture\/standalone/);
  });

  it("reads check.json files next to the results", () => {
    const dir = writeResults(fresh(), [result("a", "plugin")], {
      checks: [
        { id: "b/standalone", ok: true },
        { id: "a/standalone", ok: false, exitCode: 1 },
      ],
    });
    expect(collectChecks(dir).map((c) => c.id)).toEqual(["a/standalone", "b/standalone"]);
    expect(collectChecks(fresh())).toEqual([]);
    expect(collectResults(dir).length).toBe(1);
  });
});

describe("matrix.mjs", () => {
  it("parses its options and refuses anything else", () => {
    expect(parseArgs([])).toEqual({
      out: null,
      fixtures: null,
      changedFile: null,
      browsers: null,
      cellTimeoutMs: 600_000,
      budgetMs: null,
      checks: true,
      dryRun: false,
      listBrowsers: false,
      realWorld: null,
      start: true,
      canvas: true,
      prompts: true,
      makeReal: true,
    });
    expect(
      parseArgs([
        "--out",
        "o",
        "--fixtures",
        "vite-*,next-app-client",
        "--changed-file",
        "c",
        "--browsers",
        "firefox,webkit",
        "--cell-timeout",
        "30",
        "--budget-min",
        "2",
        "--no-checks",
        "--dry-run",
        "--list-browsers",
      ]),
    ).toEqual({
      out: "o",
      fixtures: ["vite-*", "next-app-client"],
      changedFile: "c",
      browsers: ["firefox", "webkit"],
      cellTimeoutMs: 30_000,
      budgetMs: 120_000,
      checks: false,
      dryRun: true,
      listBrowsers: true,
      realWorld: null,
      start: true,
      canvas: true,
      prompts: true,
      makeReal: true,
    });
    for (const bad of [
      ["--fixtures", "a b"],
      ["--fixtures", "../x"],
      ["--fixtures", "a;rm"],
      ["--fixtures"],
      ["--browsers", "opera"],
      ["--cell-timeout", "0"],
      ["--budget-min", "soon"],
      ["--wat"],
      ["stray"],
    ])
      expect(() => parseArgs(bad), bad.join(" ")).toThrow(UsageError);
  });

  /** A product folder with two fixtures and a built CLI marker, and a stand-in for the processes. */
  function sandbox() {
    const root = fresh();
    const put = (name, manifest, pkg) => {
      const dir = join(root, "scripts", "compat", "test", "fixtures", name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "compat.json"), JSON.stringify({ schemaVersion: 1, name, labels: { react: "19" }, ...manifest }));
      writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
      writeFileSync(join(dir, "package-lock.json"), "{}");
    };
    put("alpha", { modes: { plugin: {}, "zero-config": {} } }, { dependencies: { vite: "8.0.0" } });
    put("beta", { modes: { "zero-config": { expected: "fail", ticket: 7 } } }, { dependencies: { webpack: "5.0.0" } });
    mkdirSync(join(root, "packages", "cli", "dist"), { recursive: true });
    writeFileSync(join(root, "packages", "cli", "dist", "index.js"), "");
    writeFileSync(join(root, "scripts", "compat", "standalone.mjs"), "");
    writeFileSync(
      join(root, "scripts", "compat", "budgets.json"),
      JSON.stringify({ schemaVersion: 1, checks: [{ id: "later", run: ["scripts/compat/later.mjs"], fixtures: ["alpha"] }] }),
    );
    return root;
  }
  const outArg = (args) => args[args.indexOf("--out") + 1];

  it("runs every cell and check one after another and leaves a result for each, a crash result where a run left none", async () => {
    const root = sandbox();
    const out = fresh();
    const calls = [];
    const run = async (args, opts) => {
      calls.push({ args: args.map((a) => a.replace(root, "<root>").replace(out, "<out>")), timeoutMs: opts.timeoutMs });
      const script = args[0];
      if (script.endsWith("run.mjs")) {
        const [, path, , mode] = args;
        const fx = path.split("/").pop();
        if (fx === "alpha" && mode === "plugin") writeFileSync(join(outArg(args), "result.json"), JSON.stringify(result("alpha", "plugin")));
        if (fx === "alpha" && mode === "zero-config") return { code: null, signal: "SIGKILL", timedOut: true, output: "still starting", durationMs: 30_000 };
        if (fx === "beta") return { code: 1, signal: null, timedOut: false, output: "TypeError: boom", durationMs: 1200 };
        return { code: 0, signal: null, timedOut: false, output: "ok", durationMs: 900 };
      }
      return { code: 1, signal: null, timedOut: false, output: "the page differs", durationMs: 500 };
    };
    const logged = [];
    expect(await matrixMain(["--out", out, "--cell-timeout", "30"], { root, run, log: (l) => logged.push(l) })).toBe(0);

    expect(calls.map((c) => c.args.join(" "))).toEqual([
      `<root>/scripts/compat/run.mjs scripts/compat/test/fixtures/alpha --mode plugin --out <out>/alpha/plugin`,
      `<root>/scripts/compat/run.mjs scripts/compat/test/fixtures/alpha --mode zero-config --out <out>/alpha/zero-config`,
      `<root>/scripts/compat/run.mjs scripts/compat/test/fixtures/beta --mode zero-config --out <out>/beta/zero-config`,
      `<root>/scripts/compat/standalone.mjs scripts/compat/test/fixtures/alpha --mode plugin`,
    ]);
    expect(calls.every((c) => c.timeoutMs === 30_000)).toBe(true);
    const results = collectResults(out);
    expect(results.map((r) => [r.fixture, r.mode, r.outcome])).toEqual([
      ["alpha", "plugin", "pass"],
      ["alpha", "zero-config", "crash"],
      ["beta", "zero-config", "crash"],
    ]);
    expect(results[1].reasons).toEqual(["the run did not finish in 30s and was stopped"]);
    expect(results[1].log).toBe("still starting");
    expect(results[2]).toMatchObject({ expected: "fail", ticket: 7, reasons: ["run.mjs exited 1 without a result"], labels: { react: "19" } });
    expect(readFileSync(join(out, "beta", "zero-config", "log.txt"), "utf8")).toBe("TypeError: boom");
    const checks = collectChecks(out);
    expect(checks.map((c) => [c.id, c.ok, c.skipped])).toEqual([
      ["alpha/standalone", false, null],
      ["later", false, "scripts/compat/later.mjs is not on this checkout"],
    ]);
    const matrix = readMatrix(out);
    expect(matrix).toMatchObject({ schemaVersion: 1, full: true, stopped: null });
    expect(matrix.finishedAt).not.toBeNull();
    expect(matrix.plan.cells.map((c) => c.id)).toEqual(["alpha/plugin/chromium", "alpha/zero-config/chromium", "beta/zero-config/chromium"]);
    expect(matrix.ran.map((r) => [r.id, r.outcome])).toEqual([
      ["alpha/plugin/chromium", "pass"],
      ["alpha/zero-config/chromium", "crash"],
      ["beta/zero-config/chromium", "crash"],
      ["alpha/standalone", "failed"],
      ["later", "skipped"],
    ]);

    // And the report over that folder: two required failures (a crash of an expected failure is not the expected failure).
    const lines = [];
    expect(trendMain([out, "--trend"], { out: (t) => lines.push(t), err: () => {}, root })).toBe(1);
    expect(lines.join("\n")).toMatch(/\*\*3 required cell\(s\) or check\(s\) regressed:\*\*/);
  });

  it("passes the browser to run.mjs only when it is not Chromium, and writes to the folder run.mjs uses for it", async () => {
    const root = sandbox();
    const out = fresh();
    const seen = [];
    const run = async (args) => {
      if (args[0].endsWith("run.mjs"))
        seen.push(
          args
            .slice(1)
            .map((a) => a.replace(out, "<out>"))
            .join(" "),
        );
      return { code: 0, signal: null, timedOut: false, output: "", durationMs: 1 };
    };
    await matrixMain(["--out", out, "--fixtures", "alpha", "--browsers", "webkit", "--no-checks"], { root, run, log: () => {} });
    expect(seen).toEqual([
      "scripts/compat/test/fixtures/alpha --mode plugin --out <out>/alpha/plugin",
      "scripts/compat/test/fixtures/alpha --mode plugin --out <out>/alpha/plugin.webkit --browser webkit",
      "scripts/compat/test/fixtures/alpha --mode zero-config --out <out>/alpha/zero-config",
      "scripts/compat/test/fixtures/alpha --mode zero-config --out <out>/alpha/zero-config.webkit --browser webkit",
    ]);
    const webkit = collectResults(out).find((r) => r.browser === "webkit");
    expect(webkit).toMatchObject({ outcome: "crash", required: false });
    expect(readMatrix(out).full).toBe(false);
  });

  it("gives run.mjs and standalone.mjs a fixture's folder, so a fixture outside scripts/compat/test/fixtures is found", async () => {
    const root = sandbox();
    const dir = join(root, "packages", "next", "test", "fixtures", "compat", "gamma");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "compat.json"), JSON.stringify({ schemaVersion: 1, name: "gamma", modes: { plugin: {} } }));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { next: "15.0.0" } }));
    writeFileSync(join(dir, "package-lock.json"), "{}");
    const out = fresh();
    const seen = [];
    const run = async (args) => {
      seen.push(
        args
          .slice(0, 2)
          .map((a) => a.replace(root, "<root>"))
          .join(" "),
      );
      return { code: 0, signal: null, timedOut: false, output: "", durationMs: 1 };
    };
    await matrixMain(["--out", out, "--fixtures", "gamma"], { root, run, log: () => {} });
    expect(seen).toEqual([
      "<root>/scripts/compat/run.mjs packages/next/test/fixtures/compat/gamma",
      "<root>/scripts/compat/standalone.mjs packages/next/test/fixtures/compat/gamma",
    ]);
    // The folder resolves from the repository root, as run.mjs and standalone.mjs resolve it.
    expect(resolveFixture(seen[0].split(" ")[1], { cwd: fresh(), product: root, fixtures: join(root, "scripts", "compat", "test", "fixtures") })).toBe(dir);
  });

  it("stops starting cells when its time budget is spent, and the plan still says what was meant to run", async () => {
    const root = sandbox();
    const out = fresh();
    let calls = 0;
    // A fake clock: each cell takes two minutes of it, and setting up takes none, however slow the runner is.
    // (With the wall clock and a 6 ms budget, a loaded runner spent the budget before the first cell: #1135.)
    let clock = Date.parse("2026-12-11T10:00:00Z");
    const run = async () => {
      calls++;
      clock += 2 * 60_000;
      return { code: 0, signal: null, timedOut: false, output: "", durationMs: 2 * 60_000 };
    };
    await matrixMain(["--out", out, "--budget-min", "1"], { root, run, log: () => {}, now: () => clock });
    expect(calls).toBe(1);
    expect(readMatrix(out).stopped).toMatch(/the time budget of 1 min ran out before alpha\/zero-config\/chromium/);
    expect(readMatrix(out).plan.cells.length).toBe(3);
  });

  it("refuses to start without a built CLI, an unknown fixture or a broken budgets.json, as usage errors", async () => {
    const root = sandbox();
    await expect(matrixMain(["--fixtures", "gamma"], { root, log: () => {} })).rejects.toThrow(/no fixture matches "gamma"/);
    rmSync(join(root, "packages", "cli", "dist", "index.js"));
    await expect(matrixMain(["--out", fresh()], { root, log: () => {} })).rejects.toThrow(/is not built/);
    writeFileSync(join(root, "scripts", "compat", "budgets.json"), "{");
    await expect(matrixMain([], { root, log: () => {} })).rejects.toBeInstanceOf(UsageError);
  });

  it("stops a process that outlives its limit, and what it started with it", async () => {
    const pidFile = join(fresh(), "child.pid");
    // A parent that starts a child of its own and then both wait: the limit must take the child too.
    const script = `const { spawn } = require("node:child_process"); const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); console.log("started"); setInterval(() => {}, 1000);`;
    const r = await runProcess(["-e", script], { cwd: tmp, timeoutMs: 1500, graceMs: 300 });
    expect(r.timedOut).toBe(true);
    expect(r.output).toContain("started");
    const child = Number(readFileSync(pidFile, "utf8"));
    await new Promise((res) => setTimeout(res, 300));
    // Gone, or only an entry nobody has collected yet (a container whose first process does not reap).
    const alive = () => {
      try {
        process.kill(child, 0);
      } catch {
        return false;
      }
      try {
        return !/^State:\s+Z/m.test(readFileSync(`/proc/${child}/status`, "utf8"));
      } catch {
        return true;
      }
    };
    expect(alive()).toBe(false);
    const quick = await runProcess(["-e", "console.log('hi'); process.exit(3)"], { cwd: tmp, timeoutMs: 10_000 });
    expect(quick).toMatchObject({ code: 3, timedOut: false });
    expect(quick.output.trim()).toBe("hi");
  }, 20_000);
});

describe("the lock and the process groups (lib/prepare.mjs)", () => {
  /** A process that takes the lock, holds it `holdMs`, gives it back and asks again at once, for `forMs`: the matrix's cells. */
  const busyHolder = (root, holdMs, forMs) => {
    const prepare = join(PRODUCT, "scripts", "compat", "lib", "prepare.mjs");
    const code = `const { acquireLock } = await import(${JSON.stringify(prepare)}); const end = Date.now() + ${forMs}; let n = 0; while (Date.now() < end) { const release = await acquireLock({ root: ${JSON.stringify(root)}, pollMs: 50 }); n++; await new Promise((r) => setTimeout(r, ${holdMs})); release(); } console.log("rounds " + n);`;
    return spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
  };

  it("serves waiters in the order they came: a series of runs cannot keep a single waiter out", async () => {
    const root = fresh();
    const holder = busyHolder(root, 400, 8000);
    let out = "";
    holder.stdout.on("data", (d) => (out += d));
    await new Promise((r) => setTimeout(r, 700));
    const t0 = Date.now();
    // The merge train's specs wait with the default poll; a shorter one keeps this test quick.
    const release = await acquireLock({ root, pollMs: 1000 });
    const waited = Date.now() - t0;
    release();
    // At most the rest of one hold plus one poll; before the queue it was the whole series (8 s).
    expect(waited).toBeLessThan(2500);
    await new Promise((r) => holder.on("close", r));
    expect(out).toMatch(/rounds \d+/);
    expect(readdirSync(join(root, "run.lock.queue"))).toEqual([]);
    expect(existsSync(join(root, "run.lock"))).toBe(false);
  }, 20_000);

  it("skips a place in the queue whose process is gone, and leaves no place behind on giving up", async () => {
    const root = fresh();
    mkdirSync(join(root, "run.lock.queue"), { recursive: true });
    writeFileSync(join(root, "run.lock.queue", `${String(Date.now() - 60_000).padStart(15, "0")}-0999999999-dead00`), "999999999");
    const release = await acquireLock({ root, pollMs: 10, waitMs: 500 });
    expect(readdirSync(join(root, "run.lock.queue"))).toEqual([]);
    await expect(acquireLock({ root, pollMs: 10, waitMs: 50 })).rejects.toThrow(/still holds/);
    expect(readdirSync(join(root, "run.lock.queue"))).toEqual([]);
    release();
  });

  it("writes down the process groups a run starts, so they can be stopped when the run cannot", async () => {
    const dir = fresh();
    const env = { INSPA_COMPAT_GROUPS: dir };
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    registerGroup(child.pid, env);
    registerGroup(child.pid, {}); // no folder: nothing written, nothing thrown
    expect(readdirSync(dir)).toEqual([String(child.pid)]);
    const closed = new Promise((r) => child.on("exit", (_code, signal) => r(signal)));
    expect(killRegisteredGroups(dir)).toEqual([child.pid]);
    expect(await closed).toBe("SIGKILL");
    expect(readdirSync(dir)).toEqual([]);
    registerGroup(12345, env);
    unregisterGroup(12345, env);
    expect(readdirSync(dir)).toEqual([]);
    expect(killRegisteredGroups(join(dir, "nowhere"))).toEqual([]);
  });
});

describe("stopping the matrix with a signal (real processes)", () => {
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
    } catch {
      return false;
    }
    try {
      return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
    } catch {
      return true;
    }
  };
  const until = async (check, ms = 10_000) => {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) throw new Error("timed out waiting");
      await new Promise((r) => setTimeout(r, 50));
    }
  };

  /**
   * A product folder whose run.mjs stands in for the real one: it takes the real lock, starts a
   * server in a process group of its own and writes it down, as measure.mjs does. `stubborn` ignores
   * SIGTERM (a run stuck in its clean-up), so only SIGKILL and the sweep can stop it.
   */
  function signalSandbox(stubborn) {
    const root = fresh();
    const fx = join(root, "scripts", "compat", "test", "fixtures", "alpha");
    mkdirSync(fx, { recursive: true });
    writeFileSync(join(fx, "compat.json"), JSON.stringify({ schemaVersion: 1, name: "alpha", modes: { plugin: {}, "zero-config": {} } }));
    writeFileSync(join(fx, "package.json"), JSON.stringify({ dependencies: { vite: "8.0.0" } }));
    mkdirSync(join(root, "packages", "cli", "dist"), { recursive: true });
    writeFileSync(join(root, "packages", "cli", "dist", "index.js"), "");
    const prepare = join(PRODUCT, "scripts", "compat", "lib", "prepare.mjs");
    const started = join(root, "started");
    mkdirSync(started);
    writeFileSync(
      join(root, "scripts", "compat", "run.mjs"),
      `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const { acquireLock, registerGroup } = await import(${JSON.stringify(prepare)});
const release = await acquireLock({ pollMs: 50 });
const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
registerGroup(server.pid);
${stubborn ? 'process.on("SIGTERM", () => {});' : 'process.on("SIGTERM", () => { try { process.kill(-server.pid, "SIGKILL"); } catch {} release(); process.exit(143); });'}
writeFileSync(${JSON.stringify(started)} + "/" + process.pid, String(server.pid));
setInterval(() => {}, 1000);
`,
    );
    const out = join(root, "out");
    const cache = join(root, "cache");
    const wrapper = join(root, "wrapper.mjs");
    writeFileSync(
      wrapper,
      `const { main } = await import(${JSON.stringify(join(PRODUCT, "scripts", "compat", "matrix.mjs"))});\nmain(["--out", ${JSON.stringify(out)}, "--no-checks"], { root: ${JSON.stringify(root)}, graceMs: 500, log: () => {} }).then((c) => process.exit(c), (e) => { console.error(e); process.exit(1); });\n`,
    );
    const firstCell = () => {
      const names = readdirSync(started);
      return names.length ? { cell: Number(names[0]), server: Number(readFileSync(join(started, names[0]), "utf8")) } : null;
    };
    return { root, out, cache, wrapper, started, firstCell };
  }

  const exitOf = (child) => new Promise((r) => child.on("close", (code, signal) => r({ code, signal })));

  it("SIGTERM to the matrix: the cell's processes stop, the lock is given back, nothing more starts, it exits 143", async () => {
    const box = signalSandbox(false);
    const matrix = spawn(process.execPath, [box.wrapper], { env: { ...process.env, INSPA_COMPAT_CACHE: box.cache }, stdio: "ignore" });
    const exited = exitOf(matrix);
    await until(() => box.firstCell());
    const { cell, server } = box.firstCell();
    expect(existsSync(join(box.cache, "run.lock"))).toBe(true);
    process.kill(matrix.pid, "SIGTERM");
    expect((await exited).code).toBe(143);
    await until(() => !alive(cell) && !alive(server), 5000);
    expect(existsSync(join(box.cache, "run.lock"))).toBe(false);
    expect(readdirSync(box.started)).toHaveLength(1); // the second cell never started
    const written = readMatrix(box.out);
    expect(written.stopped).toBe("stopped by SIGTERM during alpha/plugin/chromium");
    expect(written.ran.map((r) => [r.id, r.outcome])).toEqual([["alpha/plugin/chromium", "crash"]]);
    expect(collectResults(box.out)[0].reasons).toEqual(["the matrix was stopped (SIGTERM) while this cell ran"]);
    // And the report: the stopped cell and the one never reached are red.
    expect(trendMain([box.out, "--trend"], { out: () => {}, err: () => {}, root: box.root })).toBe(1);
  }, 20_000);

  it("through the workflow's shell line (exec node): SIGINT then SIGTERM, as the runner sends them, to a cell stuck in its clean-up", async () => {
    const box = signalSandbox(true);
    const shell = spawn("bash", ["-e", "-c", `exec node ${JSON.stringify(box.wrapper)}`], {
      env: { ...process.env, INSPA_COMPAT_CACHE: box.cache },
      stdio: "ignore",
    });
    const exited = exitOf(shell);
    await until(() => box.firstCell());
    const { cell, server } = box.firstCell();
    process.kill(shell.pid, "SIGINT"); // the runner signals the step's process: with exec, that is matrix.mjs
    await new Promise((r) => setTimeout(r, 200));
    expect(alive(cell)).toBe(true); // it ignores SIGTERM: still running inside the grace period
    process.kill(shell.pid, "SIGTERM"); // the second signal stops everything at once
    expect((await exited).code).toBe(143);
    await until(() => !alive(cell) && !alive(server), 5000);
    expect(existsSync(join(box.cache, "run.lock"))).toBe(false);
    expect(readdirSync(box.started)).toHaveLength(1);
  }, 20_000);

  it("one SIGINT and a cell that ignores SIGTERM: SIGKILL after the grace period, then the sweep; exits 130", async () => {
    const box = signalSandbox(true);
    const matrix = spawn(process.execPath, [box.wrapper], { env: { ...process.env, INSPA_COMPAT_CACHE: box.cache }, stdio: "ignore" });
    const exited = exitOf(matrix);
    await until(() => box.firstCell());
    const { cell, server } = box.firstCell();
    process.kill(matrix.pid, "SIGINT");
    expect((await exited).code).toBe(130);
    await until(() => !alive(cell) && !alive(server), 5000);
    expect(existsSync(join(box.cache, "run.lock"))).toBe(false);
    expect(readMatrix(box.out).stopped).toBe("stopped by SIGINT during alpha/plugin/chromium");
  }, 20_000);
});

describe("results that cannot be trusted, marks that no longer hold, fixtures that went away", () => {
  const quiet = (root = PRODUCT) => ({ out: () => {}, err: () => {}, root });
  const capture = () => {
    const lines = [];
    return { lines, out: (t) => lines.push(t), err: (t) => lines.push(t), root: PRODUCT };
  };

  it("an unreadable or wrong-shape file of the previous run costs its comparison, not the report", () => {
    const now = writeResults(fresh(), [result("a", "plugin"), result("b", "plugin")]);
    const before = writeResults(fresh(), [result("a", "plugin", { timings: { firstSelectableMs: 5000 } })]);
    mkdirSync(join(before, "b", "plugin"), { recursive: true });
    writeFileSync(join(before, "b", "plugin", "result.json"), '{"fixture": "b", "mo');
    mkdirSync(join(before, "c", "plugin"), { recursive: true });
    writeFileSync(join(before, "c", "plugin", "result.json"), "[1,2]");
    mkdirSync(join(before, "_checks", "x"), { recursive: true });
    writeFileSync(join(before, "_checks", "x", "check.json"), "null");
    expect(readRun(before)).toMatchObject({
      results: [expect.objectContaining({ fixture: "a" })],
      checks: [],
      unreadable: [join("_checks", "x", "check.json"), join("b", "plugin", "result.json"), join("c", "plugin", "result.json")],
    });
    const t = capture();
    expect(trendMain([now, "--trend", "--previous", before], t)).toBe(0);
    const text = t.lines.join("\n");
    expect(text).toMatch(/^Compared with: the previous run \(1 cell\(s\), 0 check\(s\); 3 file\(s\) of it unreadable and left out: /);
    expect(text).toMatch(/\| a .*\| \+1\.0s/);
    expect(text).toMatch(/\| b .*\| new/);
  });

  it("a previous run that cannot be read at all is no previous run, and the table says why", () => {
    const now = writeResults(fresh(), [failed("a", "plugin")]);
    const before = fresh();
    mkdirSync(join(before, "a", "plugin"), { recursive: true });
    writeFileSync(join(before, "a", "plugin", "result.json"), "");
    const t = capture();
    expect(trendMain([now, "--trend", "--previous", before], t)).toBe(1); // as this run's results say
    expect(t.lines.join("\n")).toMatch(/^Compared with: nothing\. The previous run could not be read \(1 file\(s\) unreadable: a\/plugin\/result\.json\)\./m);
    expect(t.lines.join("\n")).toMatch(/\| a .*\| no previous run/);
    const t2 = capture();
    trendMain([now, "--trend", "--previous", join(before, "missing")], t2);
    expect(t2.lines.join("\n")).toMatch(/^Compared with: nothing \(no previous run\)\./m);
  });

  it("an unreadable result of this run is a planned cell without a result: red", () => {
    const cell = {
      id: "a/plugin/chromium",
      fixture: "a",
      mode: "plugin",
      browser: "chromium",
      path: "p/a",
      expected: "pass",
      listed: true,
      required: true,
      react: "19",
    };
    const now = writeResults(fresh(), [], {
      matrix: { schemaVersion: 1, full: true, notes: [], stopped: null, environment: {}, plan: { cells: [cell], checks: [] } },
    });
    mkdirSync(join(now, "a", "plugin"), { recursive: true });
    writeFileSync(join(now, "a", "plugin", "result.json"), "{");
    const t = capture();
    expect(trendMain([now, "--trend"], t)).toBe(1);
    expect(t.lines.join("\n")).toMatch(/This run: 1 file\(s\) unreadable and left out: a\/plugin\/result\.json/);
    expect(t.lines.join("\n")).toMatch(/\| a .*\| not run/);
  });

  it("a cell or check excused in budgets.json that passes is listed with the entry to delete, in the flips file, and fails nothing", () => {
    const budgets = {
      schemaVersion: 1,
      cells: { "next-app/plugin": { required: false, $comment: "#1699: the copy." }, "next-pages/plugin": { required: false, $comment: "#1699, as above." } },
      checks: [{ id: "next-app/standalone", required: false, $comment: "#1699, as above." }],
    };
    expect(cellWaiver(budgets, "next-app/plugin/chromium")).toEqual({ key: 'cells["next-app/plugin"]', ticket: 1699 });
    expect(cellWaiver(budgets, "next-pages/plugin/chromium").ticket).toBe(1699);
    expect(cellWaiver(budgets, "other/plugin/chromium")).toBeNull();
    expect(checkWaiver(budgets, "next-app/standalone")).toEqual({ key: 'checks[id="next-app/standalone"]', ticket: 1699 });
    expect(checkWaiver({ checks: [{ id: "x", required: false }] }, "x")).toEqual({ key: 'checks[id="x"]', ticket: null });
    const now = writeResults(fresh(), [result("next-app", "plugin"), failed("next-pages", "plugin")], { checks: [{ id: "next-app/standalone", ok: true }] });
    const file = join(fresh(), "budgets.json");
    writeFileSync(file, JSON.stringify(budgets));
    const flips = join(fresh(), "flips.md");
    const t = capture();
    expect(trendMain([now, "--trend", "--budgets", file, "--flips", flips], t)).toBe(0);
    const text = t.lines.join("\n");
    expect(text).toMatch(/\*\*Excused in `budgets\.json`, and now passing\*\*/);
    expect(text).toContain('- `next-app/plugin/chromium` (#1699): `scripts/compat/budgets.json`, `cells["next-app/plugin"]`');
    expect(text).toContain('- `next-app/standalone` (#1699): `scripts/compat/budgets.json`, `checks[id="next-app/standalone"]`');
    expect(text).not.toMatch(/`next-pages\/plugin\/chromium` \(#1699\): `scripts\/compat\/budgets/); // still failing: its entry stays
    const notice = readFileSync(flips, "utf8");
    expect(notice.split("\n")[0]).toBe("<!-- compat-flip: next-app/plugin/chromium,next-app/standalone -->");
    expect(notice).toContain("Marked `required: false` in `scripts/compat/budgets.json` (delete the entry):");
    expect(notice).toContain('- `next-app/plugin/chromium` (#1699): `cells["next-app/plugin"]`');
  });

  it("a fixture or check the last full run had and this full run has not is listed as removed; a part of the matrix lists nothing", () => {
    const plan = { cells: [{ id: "a/plugin/chromium", fixture: "a", mode: "plugin", browser: "chromium", listed: true }], checks: [] };
    const before = [result("a", "plugin"), result("gone", "plugin"), result("gone", "zero-config")];
    const full = buildReport({ results: [result("a", "plugin")], previous: before, plan, full: true, previousChecks: [{ id: "gone/standalone", ok: true }] });
    expect(full.removed).toEqual(["gone/plugin/chromium", "gone/standalone", "gone/zero-config/chromium"]);
    expect(full.markdown).toMatch(/\*\*Removed since the last run\*\*[^\n]*\n- `gone\/plugin\/chromium`/);
    expect(full.ok).toBe(true);
    expect(buildReport({ results: [result("a", "plugin")], previous: before, plan, full: false }).removed).toEqual([]);
    // From the folders: matrix.json says whether the run was full.
    const now = writeResults(fresh(), [result("a", "plugin")], { matrix: { schemaVersion: 1, full: true, notes: [], stopped: null, environment: {}, plan } });
    const t = capture();
    trendMain([now, "--trend", "--previous", writeResults(fresh(), before)], t);
    expect(t.lines.join("\n")).toContain("- `gone/zero-config/chromium`");
  });

  it("budgets.json takes a relative slowdown, and refuses one that makes no sense", () => {
    expect(validateBudgets({ schemaVersion: 1, defaults: { maxSlowdown: 5, slowdownFloorMs: 30000 } })).toEqual([]);
    expect(validateBudgets({ schemaVersion: 1, defaults: { maxSlowdown: 1, slowdownFloorMs: -1 } }).join("\n")).toMatch(
      /maxSlowdown must be a factor above 1[\s\S]*slowdownFloorMs must be a number/,
    );
    const committed = loadBudgets();
    expect(committed.defaults.maxSlowdown).toBeGreaterThan(1);
    expect(committed.defaults.slowdownFloorMs).toBeGreaterThan(0);
    const now = writeResults(fresh(), [result("a", "plugin", { timings: { firstSelectableMs: 89000 } })]);
    const before = writeResults(fresh(), [result("a", "plugin", { timings: { firstSelectableMs: 3300 } })]);
    expect(trendMain([now, "--trend", "--previous", before], quiet())).toBe(1);
    expect(trendMain([now, "--trend"], quiet())).toBe(0); // with nothing to compare with, only the absolute budget counts
  });

  it("a plan refuses a fixture that asks for a browser the harness does not have", () => {
    const fx = {
      name: "odd",
      dir: "/x",
      path: "p/odd",
      manifest: { name: "odd", modes: { plugin: {} }, browsers: ["chromium", "safari --headed"] },
      pkg: {},
      rootPkg: {},
      lockfile: true,
    };
    expect(() => planMatrix({ fixtures: [fx], root: PRODUCT })).toThrow(
      /p\/odd\/compat\.json: browsers lists "safari --headed", not one of chromium, firefox, webkit/,
    );
  });
});

describe("the workflow", () => {
  // The repository root is the product: its .github/workflows are this repository's Actions.
  const yml = readFileSync(join(PRODUCT, ".github", "workflows", "compat.yml"), "utf8").replaceAll("\r\n", "\n");
  const job = (name) => yml.slice(yml.indexOf(`\n  ${name}:\n`), name === "matrix" ? yml.indexOf("\n  notify:\n") : undefined);
  const minutes = (text, re) => Number(re.exec(text)[1]);

  /** One step's script, as the runner gets it. */
  const stepScript = (name) => {
    const lines = yml.split("\n");
    let i = lines.findIndex((l) => l.trim() === `- name: ${name}`);
    expect(i, `no step "${name}"`).toBeGreaterThan(-1);
    while (!/^\s+run: \|$/.test(lines[i])) i++;
    const indent = lines[i].indexOf("run:") + 2;
    const out = [];
    for (i++; i < lines.length && (lines[i].trim() === "" || lines[i].search(/\S/) >= indent); i++) out.push(lines[i].slice(indent));
    return out.join("\n");
  };

  it("runs on GitHub's hosted runners on a schedule and on demand, one run at a time, with time limits", () => {
    // Weekly since #1132 (docs/company.md, CI targets), with a comment line saying why.
    expect(yml).toMatch(/schedule:\n(\s+#.*\n)*\s+- cron: "\d+ \d+ \* \* 0"/);
    expect(yml).toMatch(/workflow_dispatch:\n\s+inputs:\n\s+ref:[\s\S]+?\n\s+fixtures:/);
    expect(yml).toMatch(/concurrency:\n\s+group: compat\n\s+cancel-in-progress: false/);
    expect(yml.match(/runs-on: ubuntu-latest/g)).toHaveLength(2);
    expect(yml).not.toMatch(/self-hosted|homebrew|export PATH=|\bnice\b|strategy:/);
    const limit = minutes(job("matrix"), /timeout-minutes: (\d+)/);
    expect(limit).toBeLessThanOrEqual(360); // a hosted job's ceiling
    // The matrix stops starting cells early enough for the report, the upload and the cache.
    expect(minutes(job("matrix"), /--budget-min (\d+)/)).toBeLessThanOrEqual(limit - 30);
    expect(minutes(job("notify"), /timeout-minutes: (\d+)/)).toBeLessThanOrEqual(15);
  });

  it("brings the last full run's results and the fixtures' installs to a runner that starts empty", () => {
    // The previous results: the newest completed run on main with a `compat-results` artifact, which
    // only a full run of main uploads.
    expect(stepScript("check the inputs")).toMatch(
      /if \[ "\$REF" = main \] && \[ "\$FIXTURES" = all \]; then full=true; artifact=compat-results; else full=false; artifact="compat-results-\$REF-\$GITHUB_RUN_ID"; fi/,
    );
    const prev = stepScript(`the last full run's results (for "since last run")`);
    expect(prev).toMatch(/actions\/workflows\/compat\.yml\/runs\?branch=main&status=completed/);
    expect(prev).toMatch(/\[ "\$id" = "\$GITHUB_RUN_ID" \] && continue/);
    expect(prev).toMatch(/gh run download "\$id" --repo "\$GITHUB_REPOSITORY" --name compat-results --dir "\$PREV"/);
    expect(job("matrix")).toMatch(/name: \$\{\{ steps\.plan\.outputs\.artifact \}\}\n\s+path: \$\{\{ runner\.temp \}\}\/compat-results/);
    // The installs: restored for every run, saved only by a full run of main (a PR's code never
    // writes what main reuses), and without a lock left by another machine.
    expect(stepScript("check the inputs")).toMatch(/echo "INSPA_COMPAT_CACHE=\$HOME\/\.cache\/inspa-compat" >> "\$GITHUB_ENV"/);
    const m = job("matrix");
    expect(m).toMatch(
      /uses: actions\/cache\/restore@v\d+\n\s+with:\n\s+path: ~\/\.cache\/inspa-compat\n\s+key: compat-installs-\$\{\{ runner\.os \}\}-\$\{\{ hashFiles\('scripts\/compat\/test\/fixtures\/\*\/package-lock\.json'\) \}\}/,
    );
    expect(m.match(/uses: actions\/cache@/g)).toBeNull(); // never the combined action, which saves on any run
    const save = m.slice(m.lastIndexOf("\n      - ", m.indexOf("uses: actions/cache/save@")));
    expect(save).toMatch(
      /if: always\(\) && steps\.plan\.outputs\.full == 'true' && steps\.installs\.outputs\.cache-hit != 'true'\n\s+with:\n\s+path: ~\/\.cache\/inspa-compat\n\s+key: \$\{\{ steps\.installs\.outputs\.cache-primary-key \}\}/,
    );
    const order = ["actions/cache/restore@", 'rm -rf "$INSPA_COMPAT_CACHE/run.lock"', "exec node scripts/compat/matrix.mjs", "actions/cache/save@"].map((s) =>
      m.indexOf(s),
    );
    expect(order.every((at, i) => at > -1 && (i === 0 || at > order[i - 1]))).toBe(true);
  });

  it("reports a scheduled run that was cancelled (the time limit), not an on-demand run a person cancelled", () => {
    const cond = /\n\s+if: (.+)\n/.exec(job("notify"))[1];
    // The condition, evaluated the way GitHub would for each case.
    const evaluate = (event, result, full) =>
      new Function("github", "needs", `return ${cond.replace("always() && ", "").replaceAll("==", "===").replaceAll("!=", "!==").replaceAll("'", '"')};`)(
        { event_name: event },
        { matrix: { result, outputs: { full } } },
      );
    expect(evaluate("schedule", "cancelled", "")).toBe(true);
    expect(evaluate("schedule", "failure", "true")).toBe(true);
    expect(evaluate("schedule", "success", "true")).toBe(true); // the flips step still runs; the bug step needs a red result
    expect(evaluate("schedule", "skipped", "")).toBe(false);
    expect(evaluate("workflow_dispatch", "cancelled", "true")).toBe(false);
    expect(evaluate("workflow_dispatch", "failure", "true")).toBe(true);
    expect(evaluate("workflow_dispatch", "failure", "false")).toBe(false);
    expect(job("notify")).toMatch(/- name: open or update the bug issue\n\s+if: needs\.matrix\.result != 'success'\n/);
    expect(job("notify")).toMatch(/BUG_TITLE: "compat matrix failing on main"/);
    const bug = stepScript("open or update the bug issue");
    expect(bug).toMatch(/if \[ "\$RESULT" = cancelled \]; then/);
    // In this repository: the open issue with that title gets a comment, or a new one is opened.
    expect(bug).toMatch(
      /gh api "repos\/\$GITHUB_REPOSITORY\/issues\?state=open&per_page=100"[\s\S]+select\(\.pull_request == null and \.title == env\.BUG_TITLE\)/,
    );
    expect(bug).toMatch(/gh api "repos\/\$GITHUB_REPOSITORY\/issues\/\$NUM\/comments" -F "body=@\$BODY"/);
    expect(bug).toMatch(/gh api "repos\/\$GITHUB_REPOSITORY\/issues" -f "title=\$BUG_TITLE" -F "body=@\$BODY"/);
    expect(job("notify").match(/repos\/(?!\$GITHUB_REPOSITORY\/)/g)).toBeNull();
  });

  it("checks the whole of each input, and takes only open PRs whose branch is in this repository", async () => {
    const dir = fresh();
    mkdirSync(join(dir, "bin"));
    // A stand-in for gh, first on the PATH: the PR's state and where its branch lives.
    writeFileSync(
      join(dir, "bin", "gh"),
      '#!/bin/sh\ncase "$*" in *pulls/7*) echo "open o/r" ;; *pulls/8*) echo "open someone/fork" ;; *pulls/9*) echo "closed o/r" ;; *) exit 1 ;; esac\n',
      { mode: 0o755 },
    );
    const script = stepScript("check the inputs");
    const runIt = (REF, FIXTURES) =>
      new Promise((done) => {
        const out = join(dir, `out-${Math.random()}`);
        const env = {
          ...process.env,
          PATH: [join(dir, "bin"), process.env.PATH].join(delimiter),
          HOME: dir,
          REF,
          FIXTURES,
          GITHUB_OUTPUT: out,
          GITHUB_ENV: `${out}.env`,
          GITHUB_REPOSITORY: "o/r",
          GITHUB_RUN_ID: "5",
          RUNNER_TEMP: dir,
        };
        const child = spawn("bash", ["-e", "-c", script], { env });
        let err = "";
        child.stderr.on("data", (d) => (err += d));
        child.on("close", (code) =>
          done({ code, err, out: existsSync(out) ? readFileSync(out, "utf8") : "", env: existsSync(`${out}.env`) ? readFileSync(`${out}.env`, "utf8") : "" }),
        );
      });
    const ok = await runIt("main", "all");
    expect(ok.code, ok.err).toBe(0);
    expect(ok.out).toContain("checkout=main");
    expect(ok.out).toContain("full=true");
    expect(ok.out).toContain("artifact=compat-results\n");
    expect(ok.env).toMatch(/INSPA_COMPAT_CACHE=.+[\\/]\.cache\/inspa-compat\n/);
    const pr = await runIt("7", "affected");
    expect(pr.out).toContain("checkout=refs/pull/7/merge");
    expect(pr.out).toContain("full=false");
    expect(pr.out).toContain("artifact=compat-results-7-5");
    expect((await runIt("7", "vite-react19,next-*")).code).toBe(0);
    expect((await runIt("main", "vite-react19")).out).toContain("full=false");
    for (const [ref, fx, why] of [
      ["8", "all", /branch is in o\/r; #8 is: open someone\/fork/],
      ["9", "all", /#9 is: closed o\/r/],
      ["10", "all", /no PR #10/],
      ["main", "vite-react19\nnext-app-client", /fixtures must be/],
      ["main", "vite-react19\n$(id)", /fixtures must be/],
      ["main", "a b", /fixtures must be/],
      ["main", "affected", /needs a PR number/],
      ["main\n7", "all", /ref must be main or a PR number/],
      ["7 ", "all", /ref must be main or a PR number/],
    ]) {
      const r = await runIt(ref, fx);
      expect(r.code, `${JSON.stringify(ref)} ${JSON.stringify(fx)}`).toBe(2);
      expect(r.err).toMatch(why);
    }
  }, 30_000);

  it("never pastes an input into a script, and the job that runs the checkout's code cannot write anything", () => {
    const scripts = yml
      .split(/\n\s+run: \|\n/)
      .slice(1)
      .map((block) => block.split(/\n\s+- (?:name|uses):/)[0]);
    expect(scripts.length).toBeGreaterThan(5);
    for (const script of scripts) expect(script).not.toMatch(/\$\{\{/);
    for (const line of yml.match(/\n\s+(?:- )?run: [^|\n].*/g) ?? []) expect(line).not.toMatch(/\$\{\{/);
    expect(job("matrix")).toMatch(/permissions:\n\s+contents: read\n\s+actions: read\n\s+pull-requests: read\n/);
    expect(job("matrix")).not.toMatch(/:\s*write\b/);
    expect(yml.slice(0, yml.indexOf("\njobs:"))).not.toMatch(/:\s*write\b/);
    expect(job("matrix").match(/persist-credentials: false/g)).toHaveLength(2);
    expect(job("notify")).toMatch(/permissions:\n\s+actions: read\n\s+issues: write\n/);
    expect(job("notify")).not.toMatch(/actions\/checkout/);
    expect(job("notify")).not.toMatch(/^\s+(node|npm|npx|sh|bash) /m);
    expect(yml).not.toMatch(/secrets\./);
  });

  it("calls the matrix and the report the way they are written", () => {
    const matrix = stepScript("the matrix");
    // `exec`: a cancel or the time limit signals matrix.mjs itself, not a shell that would leave it running.
    expect(matrix.trim().split("\n").at(-1)).toBe('exec node scripts/compat/matrix.mjs "$@"');
    // A hosted runner has no Playwright browser: Chromium and what the plan lists, checked first.
    expect(matrix).toMatch(/extra=\$\(node scripts\/compat\/matrix\.mjs "\$@" --list-browsers\)\n/);
    expect(matrix).toMatch(/\[\[ "\$extra" =~ \$words \]\] \|\| \{/);
    expect(matrix).toMatch(/\nnpx playwright install --with-deps chromium \$extra\n/);
    expect(matrix.indexOf("--list-browsers")).toBeLessThan(matrix.indexOf("npx playwright install"));
    // main's report and budgets judge, whatever a PR changes in them (the repository root is the product).
    expect(job("matrix")).toMatch(/ref: main\n\s+path: \.compat-judge\n\s+sparse-checkout: scripts\/compat\n\s+persist-credentials: false/);
    const table = stepScript("the table, against the budgets and the last run");
    expect(table).toContain('JUDGE="$GITHUB_WORKSPACE/.compat-judge/scripts/compat"');
    expect(table).toMatch(
      /node "\$JUDGE\/report\.mjs" "\$OUT" --trend --budgets "\$JUDGE\/budgets\.json" --previous "\$PREV" \\\n\s+--summary "\$GITHUB_STEP_SUMMARY" --regressions "\$OUT\/regressions\.md" --flips "\$OUT\/flips\.md" \\\n\s+--issues "\$ISSUES" --gate "\$OUT\/webkit-only-stale\.md" --history "\$OUT\/not-passing-since\.json"/,
    );
    expect(job("matrix")).toMatch(/- name: the table, against the budgets and the last run\n\s+if: always\(\) && steps\.plan\.outcome == 'success'\n/);
    for (const flag of ["--summary", "--regressions", "--flips"]) expect(parseTrendArgs(["d", flag, "x"])).toBeTruthy();
    expect(parseArgs(["--out", "o", "--budget-min", "140", "--changed-file", "c", "--dry-run"]).budgetMs).toBe(140 * 60_000);
    expect(existsSync(join(PRODUCT, "scripts", "compat", "report.mjs"))).toBe(true);
    expect(existsSync(join(PRODUCT, "scripts", "compat", "budgets.json"))).toBe(true);
  });

  it("opens its issues as platform-lane board tickets", () => {
    const bug = stepScript("open or update the bug issue");
    expect(bug).toMatch(/-f "labels\[\]=bug" -f "labels\[\]=todo" -f "labels\[\]=P2" -f "labels\[\]=lane:platform"/);
    const flips = stepScript("say which expected failures now pass");
    expect(flips).toMatch(/-f "labels\[\]=todo" -f "labels\[\]=P3" -f "labels\[\]=lane:platform"/);
    // A status, a priority and a lane on each, nothing else (tools/board.py lists only such issues).
    for (const label of yml.match(/labels\[\]=[^"]+/g)) expect(label).toMatch(/^labels\[\]=(bug|todo|P[123]|lane:platform)$/);
  });

  it("names nothing outside the public repository", () => {
    expect(yml).not.toMatch(/\bagent\b|\/Users\/|@(?!localhost\b)[a-z]+\.[a-z]{2,}/i);
    for (const word of [["board", "py"].join("."), ["MISSION", "md"].join("."), ["company", "json"].join(".")]) expect(yml).not.toContain(word);
  });
});
