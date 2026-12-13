import { describe, expect, it } from "vitest";
import {
  cancelRunCommand,
  COMMANDS,
  daemonRunQueueCommands,
  EditQueuedRunRequestSchema,
  editQueuedRunCommand,
  EnqueueRunsRequestSchema,
  enqueueRunsCommand,
  MAX_ENQUEUE_TARGETS,
  pauseQueueCommand,
  ReorderRunsRequestSchema,
  reorderRunsCommand,
  resumeQueueCommand,
  runInLaneCommand,
  RunQueueEventSchema,
  runQueueCommands,
  RunRecordSchema,
  stopAllRunsCommand,
} from "../index.js";

describe("the prompt queue (#14)", () => {
  const id = "7a2d3b0f-1c8e-4d66-8b2f-3a4c5d6e7f80";
  const run = {
    id,
    author: { person: "ana", agent: "fake" },
    prompt: "make it pop",
    targets: ["src/Card.tsx:3"],
    marks: [],
    scope: { files: ["src/Card.tsx"], elements: ["src/Card.tsx:3"] },
    lane: "main",
    state: "queued",
    queuedAt: "2026-12-12T22:00:00.000Z",
    budget: { tokens: 200, usd: 0.5 },
  };

  it("enqueue takes one prompt over one or many targets, with a per-run budget", () => {
    expect(enqueueRunsCommand.name).toBe("runs.enqueue");
    expect(EnqueueRunsRequestSchema.safeParse({ prompt: "make it pop", targets: ["src/Card.tsx:3"] }).success).toBe(true);
    expect(
      EnqueueRunsRequestSchema.safeParse({ prompt: "make it pop", targets: ["src/A.tsx:3", "src/B.tsx:9:2"], budget: { tokens: 5000, usd: 1 } }).success,
    ).toBe(true);
    expect(EnqueueRunsRequestSchema.safeParse({ prompt: "  ", targets: ["src/A.tsx:3"] }).success).toBe(false);
    expect(EnqueueRunsRequestSchema.safeParse({ prompt: "p", targets: [] }).success).toBe(false);
    expect(
      EnqueueRunsRequestSchema.safeParse({ prompt: "p", targets: Array.from({ length: MAX_ENQUEUE_TARGETS + 1 }, (_, i) => `src/A.tsx:${i + 1}`) }).success,
    ).toBe(false);
    expect(EnqueueRunsRequestSchema.safeParse({ prompt: "p", targets: ["src/A.tsx:3"], budget: { tokens: -1 } }).success).toBe(false);
    expect(enqueueRunsCommand.response.safeParse({ ok: true, runs: [run, { ...run, id: "second-run" }] }).success).toBe(true);
    expect(enqueueRunsCommand.response.safeParse({ ok: true, runs: [] }).success).toBe(false);
  });

  it("cancel, stopAll and reorder name runs by their ids", () => {
    expect(cancelRunCommand.request.safeParse({ id }).success).toBe(true);
    expect(cancelRunCommand.request.safeParse({ id: "../x" }).success).toBe(false);
    expect(stopAllRunsCommand.request.safeParse({}).success).toBe(true);
    expect(stopAllRunsCommand.response.safeParse({ ok: true, stopped: [id] }).success).toBe(true);
    expect(ReorderRunsRequestSchema.safeParse({ ids: [id, "run-b"] }).success).toBe(true);
    expect(ReorderRunsRequestSchema.safeParse({ ids: [id, id] }).success).toBe(false);
    expect(ReorderRunsRequestSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(reorderRunsCommand.response.safeParse({ ok: true, queued: ["run-b", id] }).success).toBe(true);
  });

  it("the queue event carries the queued ids in order and whether the queue is paused", () => {
    expect(RunQueueEventSchema.safeParse({ type: "runs.queue", queued: [id, "run-b"], paused: false }).success).toBe(true);
    expect(RunQueueEventSchema.safeParse({ type: "runs.queue", queued: [], paused: true }).success).toBe(true);
    expect(RunQueueEventSchema.safeParse({ type: "runs.queue", queued: [] }).success).toBe(false);
    expect(RunQueueEventSchema.safeParse({ type: "runs.queue", paused: false }).success).toBe(false);
  });

  it("runs.edit changes a queued run's prompt or budget (null takes it off), and asks for at least one", () => {
    expect(EditQueuedRunRequestSchema.safeParse({ id, prompt: "make it quieter" }).success).toBe(true);
    expect(EditQueuedRunRequestSchema.safeParse({ id, budget: { tokens: 500 } }).success).toBe(true);
    expect(EditQueuedRunRequestSchema.safeParse({ id, budget: null }).success).toBe(true);
    expect(EditQueuedRunRequestSchema.safeParse({ id }).success).toBe(false);
    expect(EditQueuedRunRequestSchema.safeParse({ id, prompt: "   " }).success).toBe(false);
    expect(EditQueuedRunRequestSchema.safeParse({ id: "../x", prompt: "p" }).success).toBe(false);
    expect(EditQueuedRunRequestSchema.safeParse({ id, budget: { tokens: -1 } }).success).toBe(false);
    expect(editQueuedRunCommand.response.safeParse({ ok: true, run: { ...run, prompt: "make it quieter" } }).success).toBe(true);
  });

  it("runs.pause and runs.resume take no body and answer with the queue", () => {
    for (const c of [pauseQueueCommand, resumeQueueCommand]) {
      expect(c.request.safeParse({}).success).toBe(true);
      expect(c.response.safeParse({ ok: true, paused: c === pauseQueueCommand, queued: [id] }).success).toBe(true);
      expect(c.response.safeParse({ ok: true, queued: [id] }).success).toBe(false);
    }
  });

  it("a run stopped at its ceiling says so on its record", () => {
    expect(
      RunRecordSchema.safeParse({ ...run, state: "stopped", stopReason: "budget", usage: { provider: "fake", inputTokens: 200, outputTokens: 40 } }).success,
    ).toBe(true);
    expect(RunRecordSchema.safeParse({ ...run, state: "stopped", stopReason: "tired" }).success).toBe(false);
  });

  it("runs.runInLane takes a run id and answers with the run, now in its lane", () => {
    expect(runInLaneCommand.request.safeParse({ id: "run-b" }).success).toBe(true);
    expect(runInLaneCommand.request.safeParse({}).success).toBe(false);
    expect(runInLaneCommand.response.safeParse({ ok: true, run: { ...run, state: "running", lane: "/p/.inspa/worktrees/run-b" } }).success).toBe(true);
  });

  it("is on COMMANDS where the daemon serves it: enqueue, cancel, stopAll, reorder, runInLane, edit, pause and resume", () => {
    expect(daemonRunQueueCommands.map((c) => c.name)).toEqual([
      "runs.enqueue",
      "runs.cancel",
      "runs.stopAll",
      "runs.reorder",
      "runs.runInLane",
      "runs.edit",
      "runs.pause",
      "runs.resume",
    ]);
    for (const c of daemonRunQueueCommands) expect(COMMANDS).toContain(c);
    expect(COMMANDS).toContain(enqueueRunsCommand);
    expect(new Set(runQueueCommands.map((c) => c.path)).size).toBe(runQueueCommands.length);
  });
});
