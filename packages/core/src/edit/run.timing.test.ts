// runEdit stamps where the agent's time went on the `done` event (#1372), and says how the edit ran (#1370, #1371).
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FAKE_WIDER_HINT,
  FakeAgent,
  checkpoint,
  createSession,
  formatTimingTable,
  recentEditTimings,
  runEdit,
  timingParts,
  updateCheckpointTiming,
  type AgentAdapter,
  type EditEvent,
  type EditTask,
  type EditTiming,
  type RunOptions,
} from "../index.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));

let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-edit-timing-"));
  await cp(FIXTURE, dir, { recursive: true });
  await writeFile(join(dir, ".gitignore"), ".inspa/\n");
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const selection = { src: "src/App.tsx:7:7", component: "App" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Done = Extract<EditEvent, { type: "done" }>;

/** An agent that reads, waits, writes, waits: each phase long enough to see in the timing. */
class SlowAgent implements AgentAdapter {
  readonly name = "slow";
  readonly model = "haiku";
  seen: EditTask | undefined;
  async run(task: EditTask, opts: RunOptions) {
    this.seen = task;
    await sleep(30);
    opts.onEvent?.({ type: "tool", tool: "Read", message: "Read src/App.tsx" });
    await sleep(30);
    opts.beforeWrite?.("src/App.tsx"); // it rewrites the whole file: an agent that says what it writes (#1592)
    await writeFile(join(opts.cwd, "src/App.tsx"), "export const App = () => <main />;\n");
    opts.onEvent?.({ type: "file-changed", message: "Editing src/App.tsx", file: "src/App.tsx" });
    await sleep(30);
    return { changedFiles: ["src/App.tsx"], summary: "Done.", mode: "scoped" as const, warm: true, announced: true };
  }
}

describe("runEdit timing (#1372)", () => {
  it("records agent started, the first tool call, the first write and agent finished, with the model and mode", async () => {
    const queuedAt = Date.now() - 50; // the request reached the server 50 ms before runEdit was called
    const done = (await runEdit({ root: dir, selection, prompt: "simplify", agent: new SlowAgent(), queuedAt }).result) as Done;
    expect(done.type).toBe("done");
    const t = done.timing!;
    expect(t.queuedAt).toBe(new Date(queuedAt).toISOString());
    expect(t).toMatchObject({ mode: "scoped", model: "haiku", warm: true });
    // In order, and each phase about as long as the agent took for it.
    expect(t.agentStartedMs!).toBeGreaterThanOrEqual(50);
    expect(t.firstToolMs! - t.agentStartedMs!).toBeGreaterThanOrEqual(25);
    expect(t.firstWriteMs! - t.firstToolMs!).toBeGreaterThanOrEqual(25);
    expect(t.agentFinishedMs! - t.firstWriteMs!).toBeGreaterThanOrEqual(25);
    expect(t.agentFinishedMs!).toBeLessThan(5000);
    // What only the caller knows is left to it.
    expect(t.doneMs).toBeUndefined();
    expect(t.reloadMs).toBeUndefined();
    expect(timingParts(t).map((p) => p.ms > 0)).toEqual([true, true, true, false]);
  });

  it("the fake agent's edit is timed too: scoped for one element, open (and said so) when it needed a wider search", async () => {
    const wider = (await runEdit({ root: dir, selection, prompt: `make it pop ${FAKE_WIDER_HINT}`, agent: new FakeAgent() }).result) as Done;
    expect(wider.timing).toMatchObject({ mode: "open", widened: true, model: "fake" });
    expect(wider.widened).toBe(true);
    expect(wider.summary).toContain("Needed a wider search");
    expect(wider.files).toEqual(["src/App.tsx"]);

    const scoped = (await runEdit({ root: dir, selection, prompt: "- padding: 4px", agent: new FakeAgent() }).result) as Done;
    expect(scoped.files).toEqual(["src/App.tsx"]);
    expect(scoped.timing).toMatchObject({ mode: "scoped", model: "fake" });
    expect(scoped.timing!.firstWriteMs).toBeGreaterThanOrEqual(scoped.timing!.agentStartedMs!);
    expect(scoped.timing!.widened).toBeUndefined();
    expect(scoped.widened).toBeUndefined();
  });

  it("a new screen (seed) and a forced open task are handed to the agent as open", async () => {
    // (SlowAgent rewrites src/App.tsx, so each run below selects a file the one before left alone.)
    const plain = new SlowAgent();
    await runEdit({ root: dir, selection, prompt: "x", agent: plain }).result;
    expect(plain.seen!.mode).toBeUndefined();
    const agent = new SlowAgent();
    await runEdit({ root: dir, selection: { src: "src/Button.tsx:2:10" }, prompt: "x", agent, mode: "open" }).result;
    expect(agent.seen!.mode).toBe("open");
    const seeded = new SlowAgent();
    const built = await runEdit({ root: dir, selection: { src: "src/New.tsx:1:26" }, prompt: "build it", agent: seeded, seed: { path: "src/New.tsx", content: "export const New = () => <main />;\n" } }).result;
    expect(built, JSON.stringify(built)).toMatchObject({ type: "done" });
    expect(seeded.seen!.mode).toBe("open");
  });
});

describe("timing on the session step (#1372)", () => {
  const timing = (queuedAt: string, mode: EditTiming["mode"] = "scoped"): EditTiming => ({ queuedAt, mode, model: "haiku", agentStartedMs: 100, firstToolMs: 900, firstWriteMs: 2000, agentFinishedMs: 5000 });

  it("is stored with the step, and done / reload can be added once the step exists", async () => {
    const s = await createSession(dir, { name: "t" });
    await writeFile(join(dir, "src/App.tsx"), "export const App = () => <main />;\n");
    const cp1 = await checkpoint(s, { kind: "prompt", prompt: "simplify", timing: timing("2026-11-11T10:00:00.000Z") });
    expect(await updateCheckpointTiming(s, cp1.at, { doneMs: 5100 })).toBe(true);
    expect(await updateCheckpointTiming(s, cp1.at, { reloadMs: 5300 })).toBe(true);
    expect(s.checkpoints[1]!.timing).toMatchObject({ mode: "scoped", agentFinishedMs: 5000, doneMs: 5100, reloadMs: 5300 });
    // No such step, or a step that was never timed: nothing changes.
    expect(await updateCheckpointTiming(s, "1999-01-01T00:00:00.000Z", { doneMs: 1 })).toBe(false);
    await writeFile(join(dir, "src/App.tsx"), "export const App = () => <main id='a' />;\n");
    const manual = await checkpoint(s, { kind: "manual", summary: "outside edit" });
    expect(await updateCheckpointTiming(s, manual.at, { doneMs: 1 })).toBe(false);

    // Saved with the session: the last edits, newest first, as `inspa doctor --timings` prints them.
    await writeFile(join(dir, "src/App.tsx"), "export const App = () => <main id='b' />;\n");
    await checkpoint(s, { kind: "text", prompt: 'Text: "a" → "b"', timing: { queuedAt: "2026-11-11T10:05:00.000Z", mode: "direct", firstWriteMs: 8, doneMs: 30 } });
    const rows = await recentEditTimings(dir);
    expect(rows.map((r) => [r.timing.mode, r.title])).toEqual([
      ["direct", 'Text: "a" → "b"'],
      ["scoped", "simplify"],
    ]);
    expect(rows[1]!.timing.reloadMs).toBe(5300);
    expect(await recentEditTimings(dir, 1)).toHaveLength(1);
    const table = formatTimingTable(rows);
    expect(table).toMatch(/2026-11-11 10:00:00Z\s+scoped\s+haiku\s+5\.3 s\s+0\.9 s\s+1\.1 s\s+3\.0 s\s+0\.3 s\s+0\.2 s\s+simplify/);
  });

  it("several updates at once all land (saves of one session are serialized)", async () => {
    const s = await createSession(dir, { name: "t" });
    await writeFile(join(dir, "src/App.tsx"), "export const App = () => <main />;\n");
    const cp1 = await checkpoint(s, { kind: "prompt", prompt: "simplify", timing: timing("2026-11-11T10:00:00.000Z") });
    await Promise.all([updateCheckpointTiming(s, cp1.at, { doneMs: 5100 }), updateCheckpointTiming(s, cp1.at, { reloadMs: 5300 }), updateCheckpointTiming(s, cp1.at, { doneMs: 5200 })]);
    const [row] = await recentEditTimings(dir);
    expect(row!.timing).toMatchObject({ doneMs: 5200, reloadMs: 5300 });
  });

  it("a project without sessions has no timings", async () => {
    expect(await recentEditTimings(dir)).toEqual([]);
  });
});
