import { describe, expect, it } from "vitest";
import { RUN_EVENT_TYPES, type RunEvent, RunEventSchema } from "./index.js";

const author = { person: "Maya", agent: "claude", model: "claude-sonnet" };
const created = (runId: string, extra: Partial<Extract<RunEvent, { type: "run.created" }>> = {}): RunEvent => ({
  type: "run.created",
  runId,
  at: "2026-11-28T10:00:00Z",
  prompt: "Make overdue rows impossible to miss",
  author,
  state: "running",
  ...extra,
});
const held = { id: "r1", ref: "refs/inspa/runs/r1", reasons: ["files" as const], maxFiles: 5 };

describe("run events (#314)", () => {
  it("has the five run.* events", () => {
    expect(RUN_EVENT_TYPES).toEqual(["run.created", "run.state", "run.progress", "run.cost", "run.check"]);
    for (const e of [
      created("r1", { plan: ["Tint overdue rows", "Bold the amount", "Sort overdue first"], targets: ["src/InvoiceTable.tsx:42"] }),
      { type: "run.state", runId: "r1", at: "t", state: "waiting", needsApproval: held },
      {
        type: "run.progress",
        runId: "r1",
        at: "t",
        step: { n: 2, of: 3, title: "Bold the amount" },
        file: "src/InvoiceTable.tsx",
        activity: "Editing InvoiceTable.tsx",
      },
      { type: "run.cost", runId: "r1", at: "t", usage: { provider: "claude", costUsd: 0.04 }, today: { usd: 1.12, capUsd: 5 } },
    ]) {
      expect(RunEventSchema.safeParse(e).success).toBe(true);
    }
  });

  it("refuses a step past the plan, parts that add up to more than there are, and a card line with a break", () => {
    const progress = { type: "run.progress", runId: "r1", at: "t" };
    expect(RunEventSchema.safeParse({ ...progress, step: { n: 4, of: 3 } }).success).toBe(false);
    expect(RunEventSchema.safeParse({ ...progress, step: { n: 0, of: 3 } }).success).toBe(false);
    expect(RunEventSchema.safeParse({ ...progress, parts: { of: 4, done: 3, failed: 2 } }).success).toBe(false);
    expect(RunEventSchema.safeParse({ ...progress, activity: "two\nlines" }).success).toBe(false);
    expect(RunEventSchema.safeParse({ ...progress, activity: "   " }).success).toBe(false);
    expect(RunEventSchema.safeParse({ ...progress, runId: "../x" }).success).toBe(false);
    // A run starts queued, waiting or running, never landed.
    expect(RunEventSchema.safeParse({ ...created("r1"), state: "landed" }).success).toBe(false);
    expect(RunEventSchema.safeParse({ ...created("r1"), prompt: " " }).success).toBe(false);
  });
});
