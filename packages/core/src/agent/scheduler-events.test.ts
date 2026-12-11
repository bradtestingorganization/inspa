import { type RunEvent, RunEventSchema } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { applyRunEvent } from "../edit/run-events.js";
import type { RunRecord } from "./scheduler.js";
import { schedulerRunEvents } from "./scheduler-events.js";

const record = (over: Partial<RunRecord> = {}): RunRecord => ({
  id: "r2",
  author: { person: "Sam", agent: "fake" },
  prompt: "Overdue pill uses danger",
  targets: ["src/StatusPill.tsx:3"],
  marks: [],
  scope: { files: ["src/StatusPill.tsx"], elements: [] },
  lane: "main",
  state: "queued",
  queuedAt: "2026-12-11T01:00:00.000Z",
  ...over,
});

const wait = { runId: "r1", holder: "Maya", scope: "StatusPill.tsx" };

/** Every event the mapper makes is one the protocol accepts. */
function feed(records: RunRecord[]): RunEvent[] {
  const map = schedulerRunEvents();
  const out = records.flatMap((r, i) => map(r, `2026-12-11T01:00:0${i}.000Z`));
  for (const e of out) expect(() => RunEventSchema.parse(e)).not.toThrow();
  return out;
}

const fold = (events: RunEvent[]) => events.reduce<ReturnType<typeof applyRunEvent>>((cards, e) => applyRunEvent(cards, e), []);

describe("schedulerRunEvents: the scheduler's records as run events (RN-3)", () => {
  it("creates a run once, then sends what it waits for, and only what changed", () => {
    const events = feed([
      record(),
      record({ waitingOn: wait }),
      record({ waitingOn: wait }), // the same record again: nothing new
      record({ state: "running", base: "abc" }),
    ]);
    expect(events.map((e) => e.type)).toEqual(["run.created", "run.state", "run.state"]);
    expect(events[0]).toMatchObject({
      type: "run.created",
      runId: "r2",
      at: "2026-12-11T01:00:00.000Z",
      state: "queued",
      author: { person: "Sam", agent: "fake" },
    });
    expect(events[1]).toMatchObject({ type: "run.state", state: "queued", waitingOn: wait });
    expect(events[2]).toEqual({ type: "run.state", runId: "r2", at: "2026-12-11T01:00:03.000Z", state: "running" });
    // The card says who holds what while it is queued, and drops it once it runs.
    expect(fold(events.slice(0, 2))[0]?.waitingOn).toEqual(wait);
    expect(fold(events)[0]?.waitingOn).toBeUndefined();
  });

  it("sends a lane run waiting to land as running with what it waits for, then landing and landed", () => {
    const lane = "/repo/.inspa/worktrees/r2";
    const events = feed([
      record({ state: "running", lane }),
      record({ state: "running", lane, head: "h1", waitingOn: wait }),
      record({ state: "landing", lane, head: "h1" }),
      record({ state: "landed", lane, head: "h1" }),
    ]);
    expect(events.map((e) => (e.type === "run.state" || e.type === "run.created" ? [e.type, e.state] : [e.type]))).toEqual([
      ["run.created", "running"],
      ["run.state", "running"],
      ["run.state", "landing"],
      ["run.state", "landed"],
    ]);
    expect(fold(events.slice(0, 2))[0]).toMatchObject({ state: "running", waitingOn: wait });
    expect(fold(events)[0]).toMatchObject({ state: "landed" });
    expect(fold(events)[0]?.waitingOn).toBeUndefined();
  });

  it("carries the question, the cost, an approval hold, and the reason a run stopped", () => {
    const usage = { provider: "anthropic" as const, inputTokens: 900, outputTokens: 100 };
    const question = { questionId: "q1", text: "Every tab, or only All?", quickAnswers: ["Every tab", "Only All"] };
    const events = feed([
      record({ state: "running" }),
      record({ state: "waiting", question }),
      record({ state: "running", usage }),
      record({ state: "stopped", usage, error: "It reached its budget of 1000 tokens (1000 used).", stopReason: "budget" }),
    ]);
    expect(events.map((e) => e.type)).toEqual(["run.created", "run.state", "run.question", "run.state", "run.cost", "run.state"]);
    expect(events[2]).toMatchObject({ type: "run.question", questionId: "q1", text: question.text, quickAnswers: question.quickAnswers });
    expect(events[4]).toMatchObject({ type: "run.cost", usage });
    expect(events[5]).toMatchObject({ type: "run.state", state: "stopped", message: "It reached its budget of 1000 tokens (1000 used)." });
    const card = fold(events)[0];
    expect(card).toMatchObject({ state: "stopped", usage });
  });

  it("creates a run first seen after it ended as queued, then moves it, and forgets it once ended", () => {
    const map = schedulerRunEvents();
    const failed = record({ state: "failed", error: "Its lease expired: no heartbeat for 30 s." });
    const first = map(failed, "t1");
    expect(first.map((e) => (e.type === "run.state" || e.type === "run.created" ? e.state : e.type))).toEqual(["queued", "failed"]);
    for (const e of first) expect(() => RunEventSchema.parse(e)).not.toThrow();
    // Forgotten: the same id again starts over (the scheduler never reuses an id).
    expect(map(failed, "t2")[0]?.type).toBe("run.created");
  });

  it("keeps a follow-up's parent on every event", () => {
    const events = feed([record({ parentRunId: "r0" }), record({ parentRunId: "r0", state: "running" })]);
    expect(events.every((e) => e.parentRunId === "r0")).toBe(true);
  });
});
