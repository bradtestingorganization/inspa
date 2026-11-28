// Parallel multi-select (#1367): one agent call per source file, at the same time, landing as one result.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FAKE_STUCK_HINT,
  FakeAgent,
  MAX_PARALLEL_GROUPS,
  buildEditPrompt,
  confineParts,
  groupMs,
  parallelSavedMs,
  parseEditTiming,
  partPrompt,
  planGroups,
  runEdit,
  scopedFiles,
  type AgentAdapter,
  type EditEvent,
  type EditGroup,
  type EditTask,
  type PartOutcome,
  type RunOptions,
  type Selection,
} from "../index.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));

let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();
const read = (rel: string) => readFile(join(dir, rel), "utf8");

const CARD = 'import "./card.css";\n\nexport function Card() {\n  return <section className="card">Card</section>;\n}\n';
const PANEL = 'import "./card.css";\n\nexport function Panel() {\n  return <aside className="panel">Panel</aside>;\n}\n';

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-groups-"));
  await cp(FIXTURE, dir, { recursive: true });
  await writeFile(join(dir, "src/Card.tsx"), CARD);
  await writeFile(join(dir, "src/Panel.tsx"), PANEL);
  await writeFile(join(dir, "src/card.css"), ".card { padding: 4px; }\n");
  await writeFile(join(dir, "src/Badge.tsx"), 'export function Badge() {\n  return <span className="badge">New</span>;\n}\n');
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

type Done = Extract<EditEvent, { type: "done" }>;
type Failed = Extract<EditEvent, { type: "error" }>;

/** <h1> and <p> in App.tsx, <button> in Button.tsx, <span> in Badge.tsx: three files, four elements. */
const THREE: Selection = {
  src: "src/App.tsx:6:7",
  component: "App",
  also: [{ src: "src/Button.tsx:2:10", component: "Button" }, { src: "src/App.tsx:12:9" }, { src: "src/Badge.tsx:2:10", component: "Badge" }],
};

async function collect(job: AsyncIterable<EditEvent>): Promise<EditEvent[]> {
  const events: EditEvent[] = [];
  for await (const e of job) events.push(e);
  return events;
}

/**
 * An agent whose calls the test holds open (#1584): every call reports in and then waits for `release()`,
 * so a test can see how many calls are in flight at one moment without measuring time. A call that is
 * stopped while it waits ends at once, like a real agent.
 */
function heldAgent() {
  const log: string[] = [];
  let inFlight = 0;
  let peak = 0;
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const watchers: Array<() => void> = [];
  const agent: AgentAdapter = {
    name: "held",
    async run(task: EditTask, opts: RunOptions) {
      const file = task.context.target.file;
      log.push(`start ${file}`);
      peak = Math.max(peak, ++inFlight);
      for (const w of watchers.splice(0)) w();
      try {
        await new Promise<void>((ok, stop) => {
          void gate.then(ok);
          const aborted = () => stop(opts.signal?.reason ?? new Error("aborted"));
          if (opts.signal?.aborted) aborted();
          else opts.signal?.addEventListener("abort", aborted, { once: true });
        });
        return await new FakeAgent().run(task, opts);
      } finally {
        inFlight--;
        log.push(`end ${file}`);
      }
    },
  };
  /** Resolves once `n` calls have started (never, when the calls run one after the other: the test then times out). */
  const started = async (n: number) => {
    while (log.filter((l) => l.startsWith("start ")).length < n) await new Promise<void>((w) => watchers.push(w));
  };
  return { agent, log, started, release: () => open(), peak: () => peak };
}

/** Let everything that is ready to run do so: several turns of the event loop, no clock. */
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

describe("planGroups (#1367)", () => {
  it("groups the selected elements by source file: one call per file, the primary's first", () => {
    const groups = planGroups(dir, THREE, "make these match");
    expect(groups.map((g) => [g.file, g.elements, g.files])).toEqual([
      ["src/App.tsx", 2, ["src/App.tsx"]],
      ["src/Button.tsx", 1, ["src/Button.tsx"]],
      ["src/Badge.tsx", 1, ["src/Badge.tsx"]],
    ]);
    // Elements of one file stay in one call: the first is its target, the rest its `also`.
    expect(groups[0]!.selection).toEqual({ src: "src/App.tsx:6:7", component: "App", also: [{ src: "src/App.tsx:12:9" }] });
    expect(groups[1]!.selection).toEqual({ src: "src/Button.tsx:2:10", component: "Button" });
  });

  it("one file, or one element, is not split", () => {
    expect(planGroups(dir, { src: "src/App.tsx:6:7" }, "x")).toEqual([]);
    expect(planGroups(dir, { src: "src/App.tsx:6:7", also: [{ src: "src/App.tsx:12:9" }, { src: "src/App.tsx:6:7" }] }, "x")).toEqual([]);
  });

  it("files that share a stylesheet go in one call, so no two calls write the same file", () => {
    const groups = planGroups(dir, { src: "src/Card.tsx:4:10", also: [{ src: "src/Badge.tsx:2:10" }, { src: "src/Panel.tsx:4:10" }] }, "x");
    expect(groups.map((g) => [g.file, g.elements, g.files])).toEqual([
      ["src/Card.tsx", 2, ["src/Card.tsx", "src/card.css", "src/Panel.tsx"]],
      ["src/Badge.tsx", 1, ["src/Badge.tsx"]],
    ]);
    expect(groups[0]!.selection.also).toEqual([{ src: "src/Panel.tsx:4:10" }]);
    // …and when that leaves a single call, the edit is not split at all.
    expect(planGroups(dir, { src: "src/Card.tsx:4:10", also: [{ src: "src/Panel.tsx:4:10" }] }, "x")).toEqual([]);
  });

  it("a file the prompt names for every element keeps the edit in one call", () => {
    const prompt = "Apply\n\n<h1> at src/App.tsx:6:\n- :hover color: red\n- :hover rule: .a:hover in src/card.css";
    expect(planGroups(dir, THREE, prompt)).toEqual([]);
  });

  it("a component definition (#1368) is grouped by its own file", () => {
    const groups = planGroups(
      dir,
      { src: "src/Button.tsx:2:10", component: "Button", usage: "src/App.tsx:13:9", scope: "component", uses: 1, also: [{ src: "src/App.tsx:6:7" }] },
      "x",
    );
    expect(groups.map((g) => g.file)).toEqual(["src/Button.tsx", "src/App.tsx"]);
    expect(groups[0]!.selection).toMatchObject({ scope: "component", uses: 1 });
  });

  it("a path outside the project is never split", () => {
    expect(planGroups(dir, { src: "src/App.tsx:6:7", also: [{ src: "../other/X.tsx:1:1" }] }, "x")).toEqual([]);
  });

  it("partPrompt: a design-canvas prompt keeps only the blocks of the call's own elements", () => {
    const prompt = ["Apply these visual changes", "<h1> at src/App.tsx:6:\n- padding: var(--space-3)", "<Button> at src/Button.tsx:2 (this instance only, at its call site):\n- color: red", "Keep the rest."].join("\n\n");
    const groups = planGroups(dir, { src: "src/App.tsx:6:7", also: [{ src: "src/Button.tsx:2:10" }] }, prompt);
    expect(partPrompt(prompt, groups[0]!, groups)).toBe("Apply these visual changes\n\n<h1> at src/App.tsx:6:\n- padding: var(--space-3)\n\nKeep the rest.");
    expect(partPrompt(prompt, groups[1]!, groups)).toContain("<Button> at src/Button.tsx:2");
    expect(partPrompt(prompt, groups[1]!, groups)).not.toContain("src/App.tsx:6");
    expect(partPrompt("make these match", groups[0]!, groups)).toBe("make these match");
  });
});

describe("a part of a parallel multi-select is scoped (#1367, #1370)", () => {
  const part = { index: 0, of: 2, otherFiles: ["src/Badge.tsx"] };

  it("scopedFiles: a part is scoped to all its elements' files; without `part` several files run open", () => {
    const task: EditTask = { prompt: "x", context: { target: { file: "src/Card.tsx", line: 4 }, also: [{ target: { file: "src/Panel.tsx", line: 4 } }] } };
    expect(scopedFiles(task, dir)).toBeUndefined();
    expect(scopedFiles({ ...task, part }, dir)).toEqual(["src/Card.tsx", "src/Panel.tsx", "src/card.css"]);
  });

  it("the prompt tells the run it is one of several and names the files to leave alone", () => {
    const task: EditTask = { prompt: "make these match", context: { target: { file: "src/App.tsx", line: 6 } }, part };
    const prompt = buildEditPrompt(task, { scopedFiles: ["src/App.tsx"] });
    expect(prompt).toContain("carried out by 2 runs at once, one per source file. You are run 1 of 2.");
    expect(prompt).toContain("Other runs are editing the other files (src/Badge.tsx) right now");
    expect(buildEditPrompt({ ...task, part: undefined as never })).not.toContain("runs at once");
  });

  it("a part that asks for a wider search fails; it is never run again on the whole project", async () => {
    const task: EditTask = { prompt: `x ${FAKE_STUCK_HINT}src/App.tsx`, context: { target: { file: "src/App.tsx", line: 6 } }, part };
    await expect(new FakeAgent().run(task, { cwd: dir })).rejects.toThrow(/could not be made inside src\/App\.tsx: it needs another file/);
    expect(await read("src/App.tsx")).not.toContain("data-inspa-edit");
    // The same task without `part` is widened, as before.
    const { part: _p, ...single } = task;
    expect(await new FakeAgent().run(single, { cwd: dir })).toMatchObject({ widened: true, changedFiles: ["src/App.tsx"] });
  });
});

describe("confineParts (#1367)", () => {
  const group = (file: string): EditGroup => ({ file, files: [file], selection: { src: `${file}:1:1` }, elements: 1 });
  const ok = (file: string, reported: string[]): PartOutcome => ({ group: group(file), ok: true, reported, startedMs: 0, finishedMs: 1, result: { changedFiles: reported, summary: "ok" } });

  it("calls that stayed in their files are left alone", () => {
    const outcomes = [ok("a.tsx", ["a.tsx"]), ok("b.tsx", ["b.tsx"])];
    expect(confineParts(outcomes)).toEqual({ revert: [] });
    expect(outcomes.every((o) => o.ok)).toBe(true);
  });

  it("a call that changed a file of no call fails; that file and its own are put back", () => {
    const outcomes = [ok("a.tsx", ["a.tsx", "shared.css"]), ok("b.tsx", ["b.tsx"])];
    expect(confineParts(outcomes)).toEqual({ revert: ["a.tsx", "shared.css"] });
    expect(outcomes.map((o) => o.ok)).toEqual([false, true]);
    expect(outcomes[0]!.message).toContain("It changed shared.css, outside its own file (a.tsx)");
  });

  it("a call that changed another call's file fails both", () => {
    const outcomes = [ok("a.tsx", ["a.tsx", "b.tsx"]), ok("b.tsx", ["b.tsx"]), ok("c.tsx", ["c.tsx"])];
    expect(confineParts(outcomes)).toEqual({ revert: ["a.tsx", "b.tsx"] });
    expect(outcomes.map((o) => o.ok)).toEqual([false, false, true]);
    expect(outcomes[1]!.message).toBe("The run for a.tsx also changed b.tsx, so this part was put back.");
  });
});

describe("runEdit: a multi-select across files (#1367)", () => {
  it("runs one call per file at the same time: all 3 calls are in flight before any of them finishes", async () => {
    // No call may finish until the test says so. One call after the other would never get past the
    // first, so seeing all three started proves they run at the same time, however slow the machine (#1584).
    const held = heldAgent();
    const HOLD = 50;
    const running = collect(runEdit({ root: dir, selection: THREE, prompt: "make these match", agent: held.agent }));
    await held.started(3);
    expect([...held.log].sort()).toEqual(["start src/App.tsx", "start src/Badge.tsx", "start src/Button.tsx"]);
    // Keep all three open for a moment so the recorded times below show the overlap too.
    await new Promise((r) => setTimeout(r, HOLD));
    expect(held.log.filter((l) => l.startsWith("end "))).toEqual([]);
    held.release();
    const events = await running;
    const done = events.at(-1) as Done;
    expect(done.type).toBe("done");
    expect(done.files).toEqual(["src/App.tsx", "src/Badge.tsx", "src/Button.tsx"]);
    expect(held.peak()).toBe(3);

    // Every selected element was edited, each file by its own call.
    const app = (await read("src/App.tsx")).split("\n");
    expect(app[5]).toContain('<h1 data-inspa-edit="a"');
    expect(app[11]).toContain('<p data-inspa-edit="a"');
    expect(await read("src/Button.tsx")).toContain('<button data-inspa-edit="a"');
    expect(await read("src/Badge.tsx")).toContain('<span data-inspa-edit="a"');

    // One result for all of it (the caller records one step), with what each call did.
    expect(events.filter((e) => e.type === "done")).toHaveLength(1);
    expect(done.partial).toBeUndefined();
    expect(done.groups!.map((g) => [g.file, g.elements, g.ok, g.changed])).toEqual([
      ["src/App.tsx", 2, true, ["src/App.tsx"]],
      ["src/Button.tsx", 1, true, ["src/Button.tsx"]],
      ["src/Badge.tsx", 1, true, ["src/Badge.tsx"]],
    ]);
    expect(done.summary).toContain("Changed 3 files with 3 agent runs at the same time, one per file.");
    expect(done.summary).toContain("src/Button.tsx: FakeAgent set");
    expect(done.usage).toMatchObject({ provider: "fake", inputTokens: 300, outputTokens: 60 });

    // The time is recorded per call (#1372): every call started before any finished, and each was
    // open for at least the hold, so running them at once saved at least one hold (in fact two).
    const t = done.timing!;
    expect(t.mode).toBe("scoped");
    expect(t.groups!.map((g) => [g.file, g.elements, g.ok])).toEqual([
      ["src/App.tsx", 2, true],
      ["src/Button.tsx", 1, true],
      ["src/Badge.tsx", 1, true],
    ]);
    const firstFinish = Math.min(...t.groups!.map((g) => g.finishedMs));
    for (const g of t.groups!) {
      expect(g.startedMs).toBeLessThanOrEqual(firstFinish);
      expect(groupMs(g)).toBeGreaterThanOrEqual(HOLD - 5);
    }
    expect(parallelSavedMs(t.groups)).toBeGreaterThanOrEqual(HOLD);
    expect(parseEditTiming(JSON.parse(JSON.stringify(t)))!.groups).toEqual(t.groups);
  });

  it("progress is per call: a `group` event when each starts and ends, and its file on every agent event", async () => {
    const events = await collect(runEdit({ root: dir, selection: THREE, prompt: "make these match", agent: new FakeAgent() }));
    const groups = events.filter((e): e is Extract<EditEvent, { type: "group" }> => e.type === "group");
    expect(groups.filter((g) => g.state === "running").map((g) => [g.index, g.of, g.file, g.elements])).toEqual([
      [0, 3, "src/App.tsx", 2],
      [1, 3, "src/Button.tsx", 1],
      [2, 3, "src/Badge.tsx", 1],
    ]);
    expect(groups.filter((g) => g.state === "done").map((g) => g.file).sort()).toEqual(["src/App.tsx", "src/Badge.tsx", "src/Button.tsx"]);
    const output = events.filter((e): e is Extract<EditEvent, { type: "agent-output" }> => e.type === "agent-output");
    expect(output.length).toBeGreaterThan(0);
    for (const e of output) expect(e.group).toBeDefined();
    expect(output.find((e) => e.event.type === "file-changed" && e.event.file === "src/Badge.tsx")!.group).toEqual({ index: 2, file: "src/Badge.tsx" });
    const context = events.find((e) => e.type === "context") as Extract<EditEvent, { type: "context" }>;
    expect(context.summary).toMatch(/^3 files at the same time: App\.tsx \(2 elements\), Button\.tsx, Badge\.tsx/);
  });

  it("each call gets only its own elements, the house rules and the history, and is told it is one of several", async () => {
    const seen: EditTask[] = [];
    const agent: AgentAdapter = {
      name: "spy",
      async run(task: EditTask, opts: RunOptions) {
        seen.push(task);
        return new FakeAgent().run(task, opts);
      },
    };
    await writeFile(join(dir, ".gitignore"), ".inspa/\n");
    const history = [{ prompt: "earlier", files: ["src/App.tsx"] }];
    const done = await runEdit({ root: dir, selection: THREE, prompt: "make these match", agent, history }).result;
    expect(done.type).toBe("done");
    expect(seen).toHaveLength(3);
    const byFile = new Map(seen.map((t) => [t.context.target.file, t]));
    expect(byFile.get("src/App.tsx")!.context.also!.map((a) => a.target.file)).toEqual(["src/App.tsx"]);
    expect(byFile.get("src/Button.tsx")!.context.also).toBeUndefined();
    expect(byFile.get("src/Button.tsx")!.part).toEqual({ index: 1, of: 3, otherFiles: ["src/App.tsx", "src/Badge.tsx"] });
    for (const t of seen) expect(t.history).toEqual(history);
  });

  it("at most 4 calls run at once", async () => {
    const files = ["A", "B", "C", "D", "E", "F"].map((n) => `src/Many${n}.tsx`);
    for (const f of files) await writeFile(join(dir, f), "export function X() {\n  return <div>x</div>;\n}\n");
    const held = heldAgent();
    const selection: Selection = { src: `${files[0]}:2:10`, also: files.slice(1).map((f) => ({ src: `${f}:2:10` })) };
    const result = runEdit({ root: dir, selection, prompt: "x", agent: held.agent }).result;
    // Four calls start and none can finish yet: a fifth must not start while they are all open.
    await held.started(MAX_PARALLEL_GROUPS);
    await settle();
    expect(held.log.filter((l) => l.startsWith("start "))).toHaveLength(MAX_PARALLEL_GROUPS);
    held.release();
    const done = (await result) as Done;
    expect(done.type).toBe("done");
    expect(done.groups).toHaveLength(6);
    expect(held.peak()).toBe(MAX_PARALLEL_GROUPS);
    expect(MAX_PARALLEL_GROUPS).toBe(4);
  });

  it("a call that needs another file fails with a clear message and leaves the others intact", async () => {
    const events = await collect(runEdit({ root: dir, selection: THREE, prompt: `make these match ${FAKE_STUCK_HINT}src/Button.tsx`, agent: new FakeAgent() }));
    const done = events.at(-1) as Done;
    expect(done.type).toBe("done");
    expect(done.partial).toBe(true);
    expect(done.files).toEqual(["src/App.tsx", "src/Badge.tsx"]);
    expect(done.groups!.map((g) => [g.file, g.ok])).toEqual([
      ["src/App.tsx", true],
      ["src/Button.tsx", false],
      ["src/Badge.tsx", true],
    ]);
    expect(done.groups![1]!.error).toMatch(/could not be made inside src\/Button\.tsx: it needs another file/);
    expect(done.groups![1]!.changed).toEqual([]);
    expect(done.summary).toContain("2 of 3 files changed. Left unchanged: Button.tsx.");
    expect(done.headline).toBe("Changed 2 of 3 files; Button.tsx left unchanged");
    expect(done.timing!.groups!.map((g) => g.ok)).toEqual([true, false, true]);
    expect(await read("src/Button.tsx")).not.toContain("data-inspa-edit");
    expect(await read("src/Badge.tsx")).toContain("data-inspa-edit");
    expect(events.some((e) => e.type === "group" && e.state === "failed" && e.file === "src/Button.tsx")).toBe(true);
  });

  it("a call that throws half way has its file put back; the rest lands", async () => {
    const agent: AgentAdapter = {
      name: "flaky",
      async run(task: EditTask, opts: RunOptions) {
        if (task.context.target.file !== "src/Badge.tsx") return new FakeAgent().run(task, opts);
        await writeFile(join(opts.cwd, "src/Badge.tsx"), "half done\n");
        opts.onEvent?.({ type: "file-changed", message: "Edited src/Badge.tsx", file: "src/Badge.tsx" });
        throw new Error("the model stopped answering");
      },
    };
    const done = (await runEdit({ root: dir, selection: THREE, prompt: "x", agent }).result) as Done;
    expect(done.type).toBe("done");
    expect(done.partial).toBe(true);
    expect(done.files).toEqual(["src/App.tsx", "src/Button.tsx"]);
    expect(done.groups![2]).toMatchObject({ file: "src/Badge.tsx", ok: false, error: "the model stopped answering" });
    expect(await read("src/Badge.tsx")).toContain('<span className="badge">');
    expect(git("status", "--porcelain")).not.toContain("Badge");
  });

  it("a call that edits a file outside its own fails, and what it did is put back", async () => {
    const agent: AgentAdapter = {
      name: "wandering",
      async run(task: EditTask, opts: RunOptions) {
        const res = await new FakeAgent().run(task, opts);
        if (task.context.target.file !== "src/Button.tsx") return res;
        await writeFile(join(opts.cwd, "src/tokens.css"), ":root { --x: 1px; }\n");
        return { ...res, changedFiles: [...res.changedFiles, "src/tokens.css"] };
      },
    };
    const done = (await runEdit({ root: dir, selection: THREE, prompt: "x", agent }).result) as Done;
    expect(done.partial).toBe(true);
    expect(done.files).toEqual(["src/App.tsx", "src/Badge.tsx"]);
    expect(done.groups![1]!.error).toContain("It changed src/tokens.css, outside its own file (src/Button.tsx)");
    expect(git("status", "--porcelain")).not.toMatch(/tokens\.css|Button\.tsx/);
  });

  it("when every call fails the edit fails and nothing is left changed", async () => {
    const prompt = `x ${FAKE_STUCK_HINT}src/App.tsx ${FAKE_STUCK_HINT}src/Button.tsx ${FAKE_STUCK_HINT}src/Badge.tsx`;
    const failed = (await runEdit({ root: dir, selection: THREE, prompt, agent: new FakeAgent() }).result) as Failed;
    expect(failed.type).toBe("error");
    expect(failed.reason).toBe("agent-failed");
    expect(failed.message).toContain("could not change any of the 3 files");
    expect(failed.message).toContain("src/Badge.tsx: This part could not be made inside src/Badge.tsx");
    expect(failed.files).toEqual([]);
    expect(git("status", "--porcelain").trim()).toBe("");
  });

  it("the design check runs once, over every call's changes together", async () => {
    const prompt = ["Apply these visual changes", "<h1> at src/App.tsx:6:\n- color: #123456", "<span> at src/Badge.tsx:2:\n- color: #654321"].join("\n\n");
    const selection: Selection = { src: "src/App.tsx:6:7", also: [{ src: "src/Badge.tsx:2:10" }] };
    const done = (await runEdit({ root: dir, selection, prompt, agent: new FakeAgent() }).result) as Done;
    expect(done.type).toBe("done");
    expect(done.groups).toHaveLength(2);
    // Each call applied only its own block…
    expect(await read("src/App.tsx")).toContain('color: "#123456"');
    expect(await read("src/App.tsx")).not.toContain("#654321");
    expect(await read("src/Badge.tsx")).toContain('color: "#654321"');
    // …and the findings of both files come in one list, on the one `done`.
    expect(done.findings!.map((f) => [f.file, f.value]).sort()).toEqual([
      ["src/App.tsx", "#123456"],
      ["src/Badge.tsx", "#654321"],
    ]);
    expect(done.diffs!.map((d) => d.file)).toEqual(["src/App.tsx", "src/Badge.tsx"]);
  });

  it("stays one call when the request needs the whole project, or when asked to (parallel: 1)", async () => {
    const seen: EditTask[] = [];
    const agent: AgentAdapter = {
      name: "spy",
      async run(task: EditTask, opts: RunOptions) {
        seen.push(task);
        return new FakeAgent().run(task, opts);
      },
    };
    const serial = (await runEdit({ root: dir, selection: THREE, prompt: "x", agent, parallel: 1 }).result) as Done;
    expect(serial.groups).toBeUndefined();
    expect(serial.timing!.groups).toBeUndefined();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.context.also).toHaveLength(3);
    git("checkout", "--", ".");
    const planned = (await runEdit({ root: dir, selection: THREE, prompt: "x", agent, plan: { steps: ["do it"] } }).result) as Done;
    expect(planned.groups).toBeUndefined();
    expect(seen).toHaveLength(2);
  });

  it("Stop cancels every call", async () => {
    // The calls are never released: each can end only by being stopped, so a result at all proves
    // Stop reached every one of them (a call that was missed would hang the test until it times out).
    const held = heldAgent();
    const job = runEdit({ root: dir, selection: THREE, prompt: "x", agent: held.agent, cancelGraceMs: 200 });
    await held.started(3);
    job.cancel("Stop");
    const end = await job.result;
    expect(end).toMatchObject({ type: "error", reason: "cancelled" });
    expect(held.log.filter((l) => l.startsWith("end "))).toHaveLength(3);
    expect(git("status", "--porcelain").trim()).toBe("");
  });
});
