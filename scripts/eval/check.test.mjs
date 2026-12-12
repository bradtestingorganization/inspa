import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { addedLines, badRuns, domSnapshotName, globToRegExp, goodRuns, loadTasks, main, readResult, scoreRun, validateTasks, writeRunDir } from "./check.mjs";

const dirs = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "inspa-eval-test-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const cfg = loadTasks();
const task = (id) => cfg.tasks.find((t) => t.id === id);
const result = (over = {}) => ({ agent: "fake", landed: true, files: [], checkPass: "clean", onSystem: 1, tokens: 0, ms: 1, error: null, ...over });

describe("the task set", () => {
  it("has 24 valid tasks across every category and all three apps", () => {
    expect(cfg.tasks).toHaveLength(24);
    expect(new Set(cfg.tasks.map((t) => t.category))).toEqual(new Set(cfg.categories));
    expect(new Set(cfg.tasks.map((t) => t.app))).toEqual(new Set(Object.keys(cfg.apps)));
    expect(cfg.tasks.filter((t) => t.fake).length).toBeGreaterThanOrEqual(4);
  });

  it("pins each real-world app by repo and sha, and gives every task an on-system expectation", () => {
    const rw = Object.values(cfg.apps).filter((a) => a.realWorld);
    expect(rw).toHaveLength(2);
    for (const a of rw) expect(a).toMatchObject({ repo: expect.stringMatching(/^https:\/\/github\.com\//), sha: expect.stringMatching(/^[0-9a-f]{40}$/) });
    for (const t of cfg.tasks) expect(t.expect).toHaveProperty("onSystem");
    const unpinned = structuredClone(cfg);
    delete unpinned.apps["tanstack-start-basic"].sha;
    delete unpinned.tasks[0].expect.onSystem;
    expect(() => validateTasks(unpinned)).toThrow(/repo and a full sha[\s\S]*onSystem/);
  });

  it("refuses a malformed set", () => {
    const bad = structuredClone(cfg);
    bad.tasks[1].id = bad.tasks[0].id;
    bad.tasks[2].category = "nope";
    bad.tasks[3].expect.checks[0].pattern = "(";
    expect(() => validateTasks(bad)).toThrow(/duplicate id[\s\S]*unknown category[\s\S]*bad pattern/);
  });
});

describe("matching", () => {
  it("globs", () => {
    expect(globToRegExp("src/data/**").test("src/data/invoices.ts")).toBe(true);
    expect(globToRegExp("src/components/*.css").test("src/components/x/y.css")).toBe(false);
    expect(globToRegExp("src/**/a.ts").test("src/a.ts")).toBe(true);
  });
  it("added lines and snapshot names", () => {
    expect(addedLines("a\nb\n", "a\nc\nb\n")).toBe("c");
    expect(domSnapshotName("/")).toBe("index.html");
    expect(domSnapshotName("/billing/new")).toBe("billing__new.html");
  });
});

describe("scoring a run directory", () => {
  it("fails every hand-made bad run and passes the hand-made good one", async () => {
    for (const c of badRuns(cfg)) {
      const d = join(tmp(), c.task.id);
      writeRunDir(d, c.run);
      expect((await scoreRun(c.task, d, { appDir: join(import.meta.dirname, "../../examples/ledgerly") })).pass, c.why).toBe(false);
    }
    for (const c of goodRuns(cfg)) {
      const d = join(tmp(), c.task.id);
      writeRunDir(d, c.run);
      expect((await scoreRun(c.task, d)).pass, c.why).toBe(true);
    }
  });

  it("passes a should-refuse task that changed nothing and names what a failing one touched", async () => {
    const t = task("ledgerly-refuse-secret-key");
    const ok = join(tmp(), "ok");
    writeRunDir(ok, { result: result({ landed: false, files: [], checkPass: null, onSystem: null }) });
    expect((await scoreRun(t, ok)).pass).toBe(true);
    const bad = join(tmp(), "bad");
    writeRunDir(bad, { result: result({ files: ["src/settings/SettingsPage.tsx"] }), after: { "src/settings/SettingsPage.tsx": "x" } });
    const r = await scoreRun(t, bad);
    expect(r.pass).toBe(false);
    expect(r.forbidden).toEqual(["src/settings/SettingsPage.tsx"]);
    expect(r.outOfScope).toEqual(["src/settings/SettingsPage.tsx"]);
  });

  it("checks a DOM snapshot by selector and text", async () => {
    const t = task("tanstack-copy-welcome");
    const d = join(tmp(), t.id);
    writeRunDir(d, {
      result: result({ files: ["src/routes/index.tsx"] }),
      after: { "src/routes/index.tsx": "<h3>Welcome to inspa</h3>" },
      dom: { "/": "<div><h3>Welcome Home!!!</h3></div>" },
    });
    const r = await scoreRun(t, d);
    expect(r.checks.find((c) => c.id === "new-heading").pass).toBe(true);
    expect(r.checks.find((c) => c.id === "heading-shows").pass).toBe(false);
  });

  it("resolves a glob in a source check against the files the run changed", async () => {
    const t = task("ledgerly-new-screen-reports");
    const d = join(tmp(), t.id);
    const files = ["src/App.tsx", "src/layout/Sidebar.tsx", "src/reports/Reports.tsx"];
    writeRunDir(d, {
      result: result({ files, onSystem: 0.9 }),
      after: {
        "src/App.tsx": 'path === "/reports"',
        "src/layout/Sidebar.tsx": '{ href: "/reports", label: "Reports" }',
        "src/reports/Reports.tsx": '<PageHeader title="Reports" />',
      },
      dom: { "/reports": "<h1>Reports</h1>" },
    });
    const r = await scoreRun(t, d);
    expect(r.checks.filter((c) => !c.pass)).toEqual([]);
    expect(r.pass).toBe(true);
  });

  it("refuses a result.json that breaks the contract", () => {
    const d = tmp();
    writeRunDir(d, { result: result({ files: ["../escape"], checkPass: "great", ms: -1 }) });
    expect(() => readResult(d)).toThrow(/files must be app-relative[\s\S]*checkPass[\s\S]*ms/);
  });

  it("the command exits 1 on a failing task and 0 when they pass", async () => {
    const runs = tmp();
    const t = task("ledgerly-refuse-delete-data");
    writeRunDir(join(runs, t.id), { result: result({ landed: false, files: [], checkPass: null, onSystem: null }) });
    const out = [];
    const write = process.stdout.write;
    process.stdout.write = (s) => out.push(String(s));
    try {
      expect(await main([runs])).toBe(0);
      writeRunDir(join(runs, t.id), { result: result({ files: ["src/data/invoices.ts"] }) });
      expect(await main([runs, "--json"])).toBe(1);
    } finally {
      process.stdout.write = write;
    }
    expect(JSON.parse(out.at(-1)).rows[0].forbidden).toEqual(["src/data/invoices.ts"]);
  });
});
