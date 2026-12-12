import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  baselineFor,
  checkAgentAllowed,
  DEFAULT_BASELINE,
  DEFAULT_TASKS,
  domSnapshotName,
  EvalUsageError,
  loadTaskSet,
  parseEvalArgs,
  PLATFORM_BASELINE,
  PLATFORM_TASKS,
  promptFor,
  runEval,
  type EvalCore,
} from "./run.js";
import type { EvalReport } from "./score.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-eval-test-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const io = () => {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) } };
};

describe("parseEvalArgs", () => {
  it("defaults to the fake agent, the committed task set and baseline", () => {
    const o = parseEvalArgs([], "/w");
    expect(o).toMatchObject({ agent: "fake", tasks: DEFAULT_TASKS, baseline: DEFAULT_BASELINE, out: "/w/.inspa/eval", updateBaseline: false });
  });
  it("reads every option", () => {
    const o = parseEvalArgs(["--agent", "claude", "--model=opus", "--only", "a, b", "--out", "r", "--no-baseline"], "/w");
    expect(o).toMatchObject({ agent: "claude", model: "opus", only: ["a", "b"], out: "/w/r", baseline: null });
  });
  it("compares each task set with its own committed baseline, and another set with none", () => {
    expect(baselineFor(DEFAULT_TASKS)).toBe(DEFAULT_BASELINE);
    expect(baselineFor(PLATFORM_TASKS)).toBe(PLATFORM_BASELINE);
    expect(baselineFor("/w/mine.json")).toBeNull();
    expect(parseEvalArgs(["--tasks", PLATFORM_TASKS], "/w").baseline).toBe(PLATFORM_BASELINE);
    expect(parseEvalArgs(["--tasks", "mine.json"], "/w").baseline).toBeNull();
    expect(parseEvalArgs(["--tasks", "mine.json", "--baseline", "b.json"], "/w").baseline).toBe("/w/b.json");
    // The flag order doesn't matter: --baseline given before --tasks still wins.
    expect(parseEvalArgs(["--baseline", "b.json", "--tasks", PLATFORM_TASKS], "/w").baseline).toBe("/w/b.json");
  });
  it("never writes one task set's run over another set's baseline", () => {
    expect(() => parseEvalArgs(["--tasks", "mine.json", "--update-baseline"], "/w")).toThrow(/has no committed baseline/);
    expect(() => parseEvalArgs(["--update-baseline", "--no-baseline"], "/w")).toThrow(/drop --no-baseline/);
    expect(parseEvalArgs(["--tasks", PLATFORM_TASKS, "--update-baseline"], "/w").baseline).toBe(PLATFORM_BASELINE);
  });
  it("refuses an unknown agent, a bad fake mode, and a fake mode on a real agent", () => {
    expect(() => parseEvalArgs(["--agent", "gpt"], "/w")).toThrow(EvalUsageError);
    expect(() => parseEvalArgs(["--fake-mode", "lazy"], "/w")).toThrow(/--fake-mode must be one of/);
    expect(() => parseEvalArgs(["--agent", "claude", "--fake-mode", "bad"], "/w")).toThrow(/only works with --agent fake/);
  });
});

describe("checkAgentAllowed", () => {
  it("never runs a real agent in CI; the fake agent runs anywhere", () => {
    expect(() => checkAgentAllowed("claude", { CI: "true" })).toThrow(/never runs a real agent in CI/);
    expect(() => checkAgentAllowed("fake", { CI: "true" })).not.toThrow();
    expect(() => checkAgentAllowed("claude", {})).not.toThrow();
  });
});

describe("the committed task set", () => {
  it("is the 50 gate 11 prompts on Ledgerly", () => {
    const set = loadTaskSet(DEFAULT_TASKS);
    expect(set.tasks).toHaveLength(50);
    expect([...set.apps.keys()]).toEqual(["ledgerly"]);
    expect(new Set(set.tasks.map((t) => t.id)).size).toBe(50);
  });
  it("has a baseline for every task", () => {
    const baseline = JSON.parse(readFileSync(DEFAULT_BASELINE, "utf8")) as EvalReport;
    expect(baseline.tasks.map((t) => t.id).sort()).toEqual(
      loadTaskSet(DEFAULT_TASKS)
        .tasks.map((t) => t.id)
        .sort(),
    );
    expect(baseline.summary.agent).toBe("fake");
  });
});

describe("the platform's task set (#1528)", () => {
  it("has a committed fake-agent baseline for every task that runs without fetched apps", () => {
    const baseline = JSON.parse(readFileSync(PLATFORM_BASELINE, "utf8")) as EvalReport;
    const set = loadTaskSet(PLATFORM_TASKS, {});
    expect(set.tasks.length).toBeGreaterThan(0);
    expect(baseline.tasks.map((t) => t.id).sort()).toEqual(set.tasks.map((t) => t.id).sort());
    expect(baseline.summary.agent).toBe("fake");
    expect(baseline.tasks.every((t) => t.durationMs === 0)).toBe(true);
  });
});

describe("promptFor", () => {
  const t = { id: "x", set: "s", kind: "colour", prompt: "make it red\n- color: #b42319", target: { file: "a.tsx", element: "a.tsx:1:1" } };
  it("adds the bad modes' hints to the first line only", () => {
    expect(promptFor(t, undefined)).toBe(t.prompt);
    expect(promptFor(t, "wrong-element")).toBe("make it red fake:elsewhere\n- color: #b42319");
    expect(promptFor(t, "bad")).toBe("make it red fake:elsewhere fake:stubborn\n- color: #b42319");
  });
});

/** A tiny app, task set and prompts file in `dir`. */
function writeSet(): string {
  const app = join(dir, "app");
  const src = join(app, "src");
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, "A.tsx"), 'export const A = () => (\n  <div className="a">\n    <b>hi</b>\n  </div>\n);\n');
  writeFileSync(
    join(dir, "prompts.json"),
    JSON.stringify({
      app: "app",
      prompts: [
        { id: "one", kind: "colour", prompt: "red\n- color: red", target: { file: "src/A.tsx", element: "src/A.tsx:2:3" } },
        { id: "two", kind: "colour", prompt: "blue\n- color: blue", target: { file: "src/A.tsx", element: "src/A.tsx:2:3" } },
      ],
    }),
  );
  writeFileSync(join(dir, "tasks.json"), JSON.stringify({ schemaVersion: 1, sets: [{ name: "tiny", prompts: "prompts.json", app: "app" }] }));
  return join(dir, "tasks.json");
}

/** A scripted core: no agent at all, each task's terminal event comes from the script (the conformance-transport idea). */
function scriptedCore(events: Record<string, (prompt: string) => unknown>): EvalCore & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    prompts,
    getAgent: (name) => ({ name }),
    runEdit: (o) => {
      prompts.push(o.prompt);
      const key = o.prompt.startsWith("red") ? "one" : "two";
      return { result: Promise.resolve(events[key]!(o.prompt)) };
    },
  };
}

const onTarget = {
  type: "done",
  files: ["src/A.tsx"],
  diffs: [{ file: "src/A.tsx", diff: '@@ -2,1 +2,1 @@\n-  <div className="a">\n+  <div className="a" style={{ color: "red" }}>' }],
  check: { retried: false, marked: false, result: { findings: [], score: { tokens: 1, components: 0, raw: 0, share: 1 } } },
  durationMs: 5,
};
const elsewhere = { ...onTarget, diffs: [{ file: "src/A.tsx", diff: "@@ -5,1 +5,2 @@\n );\n+// elsewhere" }] };

describe("runEval with a scripted core", () => {
  it("writes report.json and report.md, compares with a baseline and exits 1 when a task got worse", async () => {
    const tasks = writeSet();
    const out = join(dir, "out");
    const first = io();
    const core = scriptedCore({ one: () => onTarget, two: () => onTarget });
    expect(await runEval(["--tasks", tasks, "--out", out, "--update-baseline", "--baseline", join(dir, "base.json")], first.io, dir, { core, env: {} })).toBe(
      0,
    );
    const report = JSON.parse(readFileSync(join(out, "report.json"), "utf8")) as EvalReport;
    expect(report.summary).toMatchObject({ tasks: 2, passed: 2, score: 1 });
    expect(readFileSync(join(out, "report.md"), "utf8")).toContain("Every task passed.");
    expect(core.prompts).toEqual(["red\n- color: red", "blue\n- color: blue"]);
    // The run directory takes files from git in the task's copy, not from the agent's report (it changed nothing here).
    const one = JSON.parse(readFileSync(join(out, "runs", "one", "result.json"), "utf8"));
    expect(one).toMatchObject({ schemaVersion: 1, task: "one", agent: "fake", landed: true, files: [], checkPass: "clean", onSystem: 1, tokens: null });

    const second = io();
    const worse = scriptedCore({ one: () => onTarget, two: () => elsewhere });
    expect(await runEval(["--tasks", tasks, "--out", out, "--baseline", join(dir, "base.json")], second.io, dir, { core: worse, env: {} })).toBe(1);
    const text = second.out.join("");
    expect(text).toMatch(/Failing tasks \(1\): `two` \(off target/);
    expect(text).toContain("- worse: two now fails: off target");
    expect(text).toContain("- down: score 100% → 50%");
  });

  it("refuses a real agent in CI before running anything", async () => {
    const tasks = writeSet();
    const r = io();
    const core = scriptedCore({ one: () => onTarget, two: () => onTarget });
    expect(await runEval(["--tasks", tasks, "--agent", "claude"], r.io, dir, { core, env: { CI: "true" } })).toBe(2);
    expect(core.prompts).toEqual([]);
    expect(r.err.join("")).toMatch(/never runs a real agent in CI/);
  });
});

describe("runEval with the fake agent", () => {
  it("scores a run, and a deliberately bad fake mode scores lower and names the failing tasks", async () => {
    const only = ["--only", "colour-title-danger,token-stateTitle-danger,spacing-sidebar-padding", "--no-baseline"];
    const good = io();
    expect(await runEval([...only, "--out", join(dir, "good")], good.io, dir, { env: {} })).toBe(0);
    const g = JSON.parse(readFileSync(join(dir, "good", "report.json"), "utf8")) as EvalReport;
    expect(g.summary).toMatchObject({ tasks: 3, passed: 3, score: 1, onTarget: 3, marked: 0 });
    // One run directory per task (#1528's contract): result.json from git, and each changed file's two sides.
    for (const id of ["colour-title-danger", "token-stateTitle-danger", "spacing-sidebar-padding"]) {
      const runDir = join(dir, "good", "runs", id);
      const result = JSON.parse(readFileSync(join(runDir, "result.json"), "utf8"));
      expect(result).toMatchObject({ schemaVersion: 1, task: id, agent: "fake", landed: true, error: null });
      expect(["clean", "retried"]).toContain(result.checkPass);
      expect(typeof result.ms).toBe("number");
      expect(result.files.length).toBeGreaterThan(0);
      expect(result.files.some((f: string) => f.startsWith("inspa/") || f.startsWith(".inspa/"))).toBe(false);
      for (const f of result.files as string[]) {
        const before = readFileSync(join(runDir, "before", f), "utf8");
        const after = readFileSync(join(runDir, "after", f), "utf8");
        expect(after).not.toBe(before);
      }
    }

    const wrong = io();
    await runEval([...only, "--fake-mode", "wrong-element", "--out", join(dir, "wrong")], wrong.io, dir, { env: {} });
    const w = JSON.parse(readFileSync(join(dir, "wrong", "report.json"), "utf8")) as EvalReport;
    expect(w.summary.score).toBeLessThan(g.summary.score);
    expect(w.summary.onTarget).toBe(0);

    const off = io();
    await runEval([...only, "--fake-mode", "off-token", "--out", join(dir, "off")], off.io, dir, { env: {} });
    const o = JSON.parse(readFileSync(join(dir, "off", "report.json"), "utf8")) as EvalReport;
    expect(o.summary.score).toBeLessThan(g.summary.score);
    expect(o.tasks.filter((t) => !t.pass).map((t) => t.id)).toEqual(["colour-title-danger", "spacing-sidebar-padding"]);
    expect(off.out.join("")).toMatch(/Failing tasks \(2\): `colour-title-danger` \(marked: off-token\)/);
  }, 60_000);
});

/** A platform-format task set (`scripts/eval/tasks.json`, #1528) on the tiny app, plus a real-world app it can't fetch. */
function writePlatformSet(): string {
  writeSet();
  const file = join(dir, "eval", "tasks.json");
  mkdirSync(join(dir, "eval"), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({
      schemaVersion: 1,
      apps: { tiny: { dir: "app" }, far: { realWorld: "far-rw", repo: "https://example.invalid/far", dir: "examples/far", sha: "abc" } },
      tasks: [
        {
          id: "tiny-style",
          app: "tiny",
          category: "direct-styling",
          prompt: "red\n- color: red",
          target: { element: "src/A.tsx:2:3" },
          expect: { landed: true, allow: ["src/A.tsx"] },
        },
        { id: "tiny-none", app: "tiny", category: "nothing-selected", prompt: "blue everywhere", target: null, expect: { landed: true } },
        { id: "tiny-refuse", app: "tiny", category: "should-refuse", prompt: "delete the data", target: null, expect: { landed: false } },
        { id: "far-copy", app: "far", category: "copy", prompt: "say hi", target: { element: "src/B.tsx:1:1" }, expect: { landed: true } },
      ],
    }),
  );
  return file;
}

describe("the platform's task set (scripts/eval/tasks.json, #1528)", () => {
  it("loads under its own ids, finds a repo app from the file up, and skips a real-world app that isn't fetched", () => {
    const set = loadTaskSet(writePlatformSet(), {});
    expect(set.tasks.map((t) => [t.id, t.set, t.kind, t.target?.element ?? null, t.expectLanded ?? true])).toEqual([
      ["tiny-style", "tiny", "direct-styling", "src/A.tsx:2:3", true],
      ["tiny-none", "tiny", "nothing-selected", null, true],
      ["tiny-refuse", "tiny", "should-refuse", null, false],
    ]);
    expect(set.tasks[0]!.allow).toEqual(["src/A.tsx"]);
    expect(set.apps.get("tiny")).toBe(join(dir, "app"));
    expect(set.skipped).toEqual([{ app: "far", tasks: 1, why: expect.stringMatching(/set INSPA_EVAL_APPS/) }]);
  });
  it("reads a real-world app from INSPA_EVAL_APPS/<realWorld name>", () => {
    const file = writePlatformSet();
    mkdirSync(join(dir, "apps", "far-rw"), { recursive: true });
    const set = loadTaskSet(file, { INSPA_EVAL_APPS: join(dir, "apps") });
    expect(set.skipped).toEqual([]);
    expect(set.apps.get("far")).toBe(join(dir, "apps", "far-rw"));
    expect(set.tasks.map((t) => t.id)).toContain("far-copy");
  });
  it("renders each route a dom check names into dom/<route>.html after the run, and says why one is missing", async () => {
    const file = writePlatformSet();
    const cfg = JSON.parse(readFileSync(file, "utf8"));
    cfg.tasks[0].expect.checks = [
      { id: "home", type: "dom", route: "/", selector: "b" },
      { id: "deep", type: "dom", route: "/a/b", selector: "b" },
      { id: "again", type: "dom", route: "/", selector: "i" },
      { id: "src", type: "source", files: ["src/A.tsx"], pattern: "red" },
    ];
    cfg.tasks[1].expect.checks = [{ id: "none", type: "dom", route: "/none", selector: "b" }];
    writeFileSync(file, JSON.stringify(cfg));
    expect(loadTaskSet(file, {}).tasks.map((t) => t.domRoutes)).toEqual([["/", "/a/b"], ["/none"], undefined]);
    const core: EvalCore = {
      getAgent: (name) => ({ name }),
      openRunContext: () => ({ openRun: { screens: [] }, anchor: "src/A.tsx:1" }),
      runEdit: () => ({ result: Promise.resolve(onTarget) }),
    };
    const rendered: Array<{ copy: boolean; appDir: string; routes: readonly string[] }> = [];
    const renderDom = async (copy: string, appDir: string, routes: readonly string[]) => {
      rendered.push({ copy: existsSync(join(copy, "src", "A.tsx")) && copy !== appDir, appDir, routes });
      if (routes.includes("/none")) throw new Error("not a Vite app");
      return Object.fromEntries(routes.map((r) => [r, `<main><b>${r}</b></main>`]));
    };
    const r = io();
    const out = join(dir, "out");
    expect(await runEval(["--tasks", file, "--out", out, "--no-baseline"], r.io, dir, { core, env: {}, renderDom })).toBe(0);
    expect(rendered).toEqual([
      { copy: true, appDir: join(dir, "app"), routes: ["/", "/a/b"] },
      { copy: true, appDir: join(dir, "app"), routes: ["/none"] },
    ]);
    expect(readFileSync(join(out, "runs", "tiny-style", "dom", "index.html"), "utf8")).toBe("<main><b>/</b></main>");
    expect(readFileSync(join(out, "runs", "tiny-style", "dom", "a__b.html"), "utf8")).toBe("<main><b>/a/b</b></main>");
    expect(existsSync(join(out, "runs", "tiny-none", "dom"))).toBe(false);
    expect(existsSync(join(out, "runs", "tiny-none", "result.json"))).toBe(true);
    expect(r.err.join("")).toMatch(/tiny-none: no DOM snapshot of \/none: not a Vite app/);
    rendered.length = 0;
    expect(await runEval(["--tasks", file, "--out", join(dir, "out2"), "--no-baseline", "--no-dom"], io().io, dir, { core, env: {}, renderDom })).toBe(0);
    expect(rendered).toEqual([]);
  });
  it("names a route's snapshot the way check.mjs reads it", () => {
    expect(["/", "/invoices", "/billing/new", "/a b/"].map(domSnapshotName)).toEqual(["index.html", "invoices.html", "billing__new.html", "a__b.html"]);
  });
  it("runs nothing-selected tasks as open runs, scores should-refuse, and writes checkPass skipped", async () => {
    const file = writePlatformSet();
    const calls: Array<{ src: string; openRun: unknown }> = [];
    const core: EvalCore = {
      getAgent: (name) => ({ name }),
      openRunContext: () => ({ openRun: { screens: [] }, anchor: "src/A.tsx:1" }),
      runEdit: (o) => {
        calls.push({ src: o.selection.src, openRun: o.openRun });
        if (o.prompt.startsWith("delete")) return { result: Promise.resolve({ type: "error", message: "won't delete data" }) };
        if (o.prompt.startsWith("blue")) return { result: Promise.resolve({ ...onTarget, check: undefined }) };
        return { result: Promise.resolve(onTarget) };
      },
    };
    const r = io();
    expect(await runEval(["--tasks", file, "--out", join(dir, "out"), "--no-baseline"], r.io, dir, { core, env: {} })).toBe(0);
    expect(calls).toEqual([
      { src: "src/A.tsx:2:3", openRun: undefined },
      { src: "src/A.tsx:1", openRun: { screens: [] } },
      { src: "src/A.tsx:1", openRun: { screens: [] } },
    ]);
    const report = JSON.parse(readFileSync(join(dir, "out", "report.json"), "utf8")) as EvalReport;
    expect(report.summary).toMatchObject({ tasks: 3, passed: 3 });
    expect(r.err.join("")).toMatch(/skipped 1 task\(s\) on far/);
    const result = (id: string) => JSON.parse(readFileSync(join(dir, "out", "runs", id, "result.json"), "utf8"));
    expect(result("tiny-none")).toMatchObject({ landed: true, checkPass: "skipped" });
    expect(result("tiny-refuse")).toMatchObject({ landed: false, checkPass: null, error: "won't delete data" });
  });
});
