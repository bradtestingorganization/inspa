import { describe, expect, it } from "vitest";
import {
  cancelRunCommand,
  COMMANDS,
  daemonRunQueueCommands,
  EnqueueRunsRequestSchema,
  enqueueRunsCommand,
  MAX_ENQUEUE_TARGETS,
  ReorderRunsRequestSchema,
  reorderRunsCommand,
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
    budget: { tokens: 200, usd: 0.5 },
  };

  it("enqueue takes one prompt over one or many targets, with a per-run budget", () => {
    expect(enqueueRunsCommand.name).toBe("runs.enqueue");
    expect(
      EnqueueRunsRequestSchema.safeParse({
        prompt: "make it pop",
        targets: ["src/Card.tsx:3"],
      }).success,
    ).toBe(true);
    expect(
      EnqueueRunsRequestSchema.safeParse({
        prompt: "make it pop",
        targets: ["src/A.tsx:3", "src/B.tsx:9:2"],
        budget: { tokens: 5000, usd: 1 },
      }).success,
    ).toBe(true);
    expect(
      EnqueueRunsRequestSchema.safeParse({
        prompt: "  ",
        targets: ["src/A.tsx:3"],
      }).success,
    ).toBe(false);
    expect(
      EnqueueRunsRequestSchema.safeParse({ prompt: "p", targets: [] }).success,
    ).toBe(false);
    expect(
      EnqueueRunsRequestSchema.safeParse({
        prompt: "p",
        targets: Array.from(
          { length: MAX_ENQUEUE_TARGETS + 1 },
          (_, i) => `src/A.tsx:${i + 1}`,
        ),
      }).success,
    ).toBe(false);
    expect(
      EnqueueRunsRequestSchema.safeParse({
        prompt: "p",
        targets: ["src/A.tsx:3"],
        budget: { tokens: -1 },
      }).success,
    ).toBe(false);
    expect(
      enqueueRunsCommand.response.safeParse({
        ok: true,
        runs: [run, { ...run, id: "second-run" }],
      }).success,
    ).toBe(true);
    expect(
      enqueueRunsCommand.response.safeParse({ ok: true, runs: [] }).success,
    ).toBe(false);
  });

  it("cancel, stopAll and reorder name runs by their ids", () => {
    expect(cancelRunCommand.request.safeParse({ id }).success).toBe(true);
    expect(cancelRunCommand.request.safeParse({ id: "../x" }).success).toBe(
      false,
    );
    expect(stopAllRunsCommand.request.safeParse({}).success).toBe(true);
    expect(
      stopAllRunsCommand.response.safeParse({ ok: true, stopped: [id] })
        .success,
    ).toBe(true);
    expect(
      ReorderRunsRequestSchema.safeParse({ ids: [id, "run-b"] }).success,
    ).toBe(true);
    expect(ReorderRunsRequestSchema.safeParse({ ids: [id, id] }).success).toBe(
      false,
    );
    expect(ReorderRunsRequestSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(
      reorderRunsCommand.response.safeParse({ ok: true, queued: ["run-b", id] })
        .success,
    ).toBe(true);
  });

  it("the queue event carries the queued ids in order", () => {
    expect(
      RunQueueEventSchema.safeParse({
        type: "runs.queue",
        queued: [id, "run-b"],
      }).success,
    ).toBe(true);
    expect(
      RunQueueEventSchema.safeParse({ type: "runs.queue", queued: [] }).success,
    ).toBe(true);
    expect(RunQueueEventSchema.safeParse({ type: "runs.queue" }).success).toBe(
      false,
    );
  });

  it("a run stopped at its ceiling says so on its record", () => {
    expect(
      RunRecordSchema.safeParse({
        ...run,
        state: "stopped",
        stopReason: "budget",
        usage: { provider: "fake", inputTokens: 200, outputTokens: 40 },
      }).success,
    ).toBe(true);
    expect(
      RunRecordSchema.safeParse({
        ...run,
        state: "stopped",
        stopReason: "tired",
      }).success,
    ).toBe(false);
  });

  it("is on COMMANDS where the daemon serves it: enqueue, cancel, stopAll and reorder", () => {
    expect(daemonRunQueueCommands.map((c) => c.name)).toEqual([
      "runs.enqueue",
      "runs.cancel",
      "runs.stopAll",
      "runs.reorder",
    ]);
    for (const c of daemonRunQueueCommands) expect(COMMANDS).toContain(c);
    expect(COMMANDS).toContain(enqueueRunsCommand);
    expect(new Set(runQueueCommands.map((c) => c.path)).size).toBe(
      runQueueCommands.length,
    );
  });
});
