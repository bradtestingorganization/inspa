/** The prompt thread reducer and helpers (#256). */
import { describe, expect, it } from "vitest";
import { describeEvent } from "./api.js";
import {
  EMPTY_THREAD,
  entrySeconds,
  eventAction,
  hasRunning,
  parseThread,
  pathLabel,
  promptHistory,
  rerunMove,
  threadReducer,
  type ThreadAction,
  type ThreadEntry,
  type ThreadState,
  walkHistory,
} from "./threadModel.js";

const SEL = { src: "src/A.tsx:3:5", component: "A" };
const run = (...actions: ThreadAction[]): ThreadState => actions.reduce(threadReducer, EMPTY_THREAD);
const entry = (id: string, more: Partial<ThreadEntry> = {}): ThreadEntry => ({
  id,
  prompt: `p ${id}`,
  selection: SEL,
  status: "done",
  progress: [],
  files: [],
  ...more,
});

describe("threadReducer (#256)", () => {
  it("start → assign → progress → done", () => {
    const s = run(
      { type: "start", id: "local-1", prompt: "bigger", selection: SEL },
      { type: "assign", id: "local-1", serverId: "t1" },
      { type: "progress", id: "t1", line: "Starting your agent…" },
      { type: "progress", id: "t1", line: "Starting your agent…" }, // repeats in a row are dropped
      { type: "progress", id: "t1", line: "Changed a.tsx" },
      { type: "done", id: "t1", summary: "ok", files: ["a.tsx"], durationMs: 3 },
    );
    expect(s.entries).toEqual([
      {
        id: "t1",
        prompt: "bigger",
        selection: SEL,
        status: "done",
        progress: ["Starting your agent…", "Changed a.tsx"],
        files: ["a.tsx"],
        summary: "ok",
        durationMs: 3,
      },
    ]);
    expect(hasRunning(s)).toBe(false);
  });

  it("failed: cancelled is Stopped, anything else an error", () => {
    const s = run(
      { type: "start", id: "a", prompt: "x", selection: SEL },
      { type: "start", id: "b", prompt: "y", selection: SEL },
      { type: "failed", id: "a", message: "Cancelled from the Inspa UI", reason: "cancelled" },
      { type: "failed", id: "b", message: "boom", reason: "agent-failed" },
    );
    expect(s.entries.map((e) => [e.status, e.error])).toEqual([
      ["stopped", "Cancelled from the Inspa UI"],
      ["error", "boom"],
    ]);
  });

  it("a rerun marks the entry it replaces, also after its id is assigned", () => {
    const s = run(
      { type: "load", entries: [entry("t1", { step: 1 })] },
      { type: "start", id: "local-1", prompt: "p t1 but red", selection: SEL, replaces: "t1" },
      { type: "assign", id: "local-1", serverId: "t2" },
    );
    expect(s.entries.map((e) => [e.id, e.replaces ?? null, e.replacedBy ?? null])).toEqual([
      ["t1", null, "t2"],
      ["t2", "t1", null],
    ]);
  });

  it("load: the server's list wins, but keeps this tab's running edit, newer progress and diffs", () => {
    const diffs = [{ file: "a.tsx", status: "modified" as const, diff: "@@", added: 1, removed: 0 }];
    let s = run(
      { type: "start", id: "local-1", prompt: "a", selection: SEL },
      { type: "assign", id: "local-1", serverId: "t1" },
      { type: "done", id: "t1", files: ["a.tsx"], diffs },
      { type: "start", id: "local-2", prompt: "b", selection: SEL },
    );
    s = threadReducer(s, { type: "load", entries: [entry("t1", { step: 1, files: ["a.tsx"] })] });
    expect(s.entries.map((e) => e.id)).toEqual(["t1", "local-2"]);
    expect(s.entries[0]).toMatchObject({ step: 1, diffs });
    // A stale "running" doesn't undo a finish this tab saw.
    s = threadReducer(s, { type: "assign", id: "local-2", serverId: "t2" });
    s = threadReducer(s, { type: "progress", id: "t2", line: "newest" });
    s = threadReducer(s, { type: "load", entries: [entry("t1"), entry("t2", { status: "running", progress: ["old"] })] });
    expect(s.entries[1]!.progress).toEqual(["newest"]);
    s = threadReducer(s, { type: "done", id: "t2", files: [] });
    s = threadReducer(s, { type: "load", entries: [entry("t1"), entry("t2", { status: "running" })] });
    expect(s.entries[1]!.status).toBe("done");
    // Entries the server no longer lists (a new session) go away.
    expect(threadReducer(s, { type: "load", entries: [] }).entries).toEqual([]);
  });

  it("load: a stale list (read before the edit was registered) keeps this tab's running edit after its id is assigned (#499)", () => {
    let s = run(
      { type: "load", entries: [entry("t1")] },
      { type: "start", id: "local-1", prompt: "a", selection: SEL },
      { type: "assign", id: "local-1", serverId: "t2" },
    );
    // A GET /thread asked before POST /edit registered t2, answered after the stream named it.
    s = threadReducer(s, { type: "load", entries: [entry("t1")] });
    expect(s.entries.map((e) => [e.id, e.status])).toEqual([
      ["t1", "done"],
      ["t2", "running"],
    ]);
    expect(hasRunning(s)).toBe(true);
    // Once finished, the server's list wins again (a new session drops it).
    s = threadReducer(s, { type: "done", id: "t2", files: [] });
    s = threadReducer(s, { type: "load", entries: [entry("t1"), entry("t2")] });
    expect(s.entries.map((e) => e.id)).toEqual(["t1", "t2"]);
    expect(threadReducer(s, { type: "load", entries: [] }).entries).toEqual([]);
    // Another tab's running entry the server stops listing is not kept.
    const other = threadReducer(EMPTY_THREAD, { type: "load", entries: [entry("t5", { status: "running" })] });
    expect(threadReducer(other, { type: "load", entries: [] }).entries).toEqual([]);
  });

  it("eventAction: the thread line assigns the id, progress events add lines", () => {
    expect(eventAction("local-1", { type: "thread", id: "t9" }, describeEvent)).toEqual({ type: "assign", id: "local-1", serverId: "t9" });
    expect(eventAction("t9", { type: "started" }, describeEvent)).toEqual({ type: "progress", id: "t9", line: "Starting your agent…" });
    expect(eventAction("t9", { type: "done" }, describeEvent)).toBeNull();
  });
});

describe("prompt history (#256)", () => {
  const list = promptHistory({ entries: [entry("1", { prompt: "a" }), entry("2", { prompt: "a" }), entry("3", { prompt: "b" })] });
  it("is the session's prompts, oldest first, without repeats in a row", () => {
    expect(list).toEqual(["a", "b"]);
  });
  it("↑ starts from the newest in an empty composer, walks back, ↓ walks forward to empty", () => {
    let at: number | null = null;
    let value = "";
    const press = (dir: -1 | 1) => {
      const r = walkHistory(list, at, value, dir);
      if (r) ({ at, value } = r);
      return r;
    };
    expect(walkHistory(list, null, "", 1)).toBeNull();
    press(-1);
    expect(value).toBe("b");
    press(-1);
    expect(value).toBe("a");
    expect(press(-1)).toBeNull(); // oldest: stays
    press(1);
    expect(value).toBe("b");
    press(1);
    expect([at, value]).toEqual([null, ""]);
  });
  it("never replaces a typed prompt", () => {
    expect(walkHistory(list, null, "typing", -1)).toBeNull();
    expect(walkHistory(list, 1, "b edited", -1)).toBeNull();
    expect(walkHistory([], null, "", -1)).toBeNull();
  });
});

describe("rerunMove (#256)", () => {
  it("undoes the current step, drops an earlier one, does nothing without a step", () => {
    expect(rerunMove(entry("t1", { step: 3 }), 3)).toEqual({ action: "undo" });
    expect(rerunMove(entry("t1", { step: 1 }), 3)).toEqual({ action: "drop", n: 1 });
    expect(rerunMove(entry("t1"), 3)).toBeNull();
  });
});

describe("parseThread (#256)", () => {
  it("keeps well-formed entries", () => {
    const out = parseThread({
      session: "s1",
      entries: [
        { id: "t1", prompt: "a", selection: { src: "x:1:1", component: "X", rect: {} }, status: "done", progress: ["p", 3], files: ["x"], step: 2, undone: true, summary: "ok" },
        { id: "t2", prompt: "b", selection: {}, status: "done" },
        { id: "t3", prompt: "c", selection: { src: "y" }, status: "weird" },
        "junk",
      ],
    });
    expect(out).toEqual([
      { id: "t1", prompt: "a", selection: { src: "x:1:1", component: "X" }, status: "done", progress: ["p"], files: ["x"], step: 2, undone: true, summary: "ok" },
    ]);
    expect(parseThread(null)).toEqual([]);
  });
});

describe("pathLabel: the path and the time on the change itself (#1494)", () => {
  const AT = "2026-11-14T10:00:00Z";

  it("Direct, Scoped and Open (needed a wider search), each with its time", () => {
    expect(pathLabel({ queuedAt: AT, mode: "direct", firstWriteMs: 12, doneMs: 40, reloadMs: 190 }).text).toBe("Direct · 0.2 s");
    expect(pathLabel({ queuedAt: AT, mode: "scoped", agentFinishedMs: 8200, doneMs: 8250, reloadMs: 8400 }).text).toBe("Scoped · 8.4 s");
    expect(pathLabel({ queuedAt: AT, mode: "open", widened: true, agentFinishedMs: 30800, doneMs: 31020 }).text).toBe("Open (needed a wider search) · 31 s");
    expect(pathLabel({ queuedAt: AT, mode: "open", agentFinishedMs: 12000, doneMs: 12100 })).toEqual({ path: "Open", time: "12 s", warm: false, text: "Open · 12 s" });
  });

  it("a warm edit adds warm", () => {
    const warm = pathLabel({ queuedAt: AT, mode: "scoped", warm: true, agentFinishedMs: 2100, doneMs: 2140 });
    expect(warm.warm).toBe(true);
    expect(warm.text).toBe("Scoped · 2.1 s · warm");
  });

  it("the time keeps a decimal under ten seconds and drops it from there", () => {
    expect([40, 200, 9940, 9950, 31040, 60000].map(entrySeconds)).toEqual(["40 ms", "0.2 s", "9.9 s", "10 s", "31 s", "60 s"]);
  });

  it("parseThread keeps a well-formed timing on an entry and drops a malformed one", () => {
    const entry = { id: "t1", prompt: "p", selection: { src: "a.tsx:1:1" }, status: "done" };
    const [ok, bad] = parseThread({ entries: [{ ...entry, timing: { queuedAt: AT, mode: "scoped", doneMs: 900, warm: true, junk: 1 } }, { ...entry, id: "t2", timing: { mode: "fast" } }] });
    expect(ok!.timing).toEqual({ queuedAt: AT, mode: "scoped", doneMs: 900, warm: true });
    expect(bad!.timing).toBeUndefined();
  });
});
