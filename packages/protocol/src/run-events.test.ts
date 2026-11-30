import { describe, expect, it } from "vitest";
import { answerRunCommand, COMMANDS, RUN_EVENT_TYPES, type RunEvent, RunEventSchema, resolveRunCommand } from "./index.js";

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
  it("has the six run.* events", () => {
    expect(RUN_EVENT_TYPES).toEqual(["run.created", "run.state", "run.progress", "run.cost", "run.question", "run.check"]);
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

describe("run events for the cards that need the designer (#443, RN-5, RN-6, RN-7, RN-10)", () => {
  const question = {
    type: "run.question",
    runId: "r1",
    at: "t",
    questionId: "q1",
    text: "Sort first on every tab, or only on All?",
    quickAnswers: ["Every tab", "Only All"],
    target: "src/InvoiceTable.tsx:42",
  };
  const merge = {
    element: "StatusPill",
    ours: { who: "Yours", source: '<Pill tone="red">Overdue</Pill>', location: "src/StatusPill.tsx:8:3" },
    theirs: { who: "Maya's", runId: "r2", source: '<Pill tone="orange">Overdue</Pill>', location: "src/StatusPill.tsx:8:3" },
  };
  const failure = {
    step: 2,
    error: { kind: "TypeError", message: "Cannot read properties of undefined (reading 'amount')", location: "src/InvoiceTable.tsx:42" },
    triedFix: true,
    choices: ["fix", "undo-step", "retry-from-last-good"],
    ref: "refs/inspa/runs/r1",
  };
  const state = (s: string, extra: Record<string, unknown>) => ({ type: "run.state", runId: "r1", at: "t", state: s, ...extra });

  it("parses the approval detail with a guest, a question, both versions of a merge and a failure", () => {
    const approval = {
      ...held,
      reasons: ["behaviour" as const],
      files: ["src/useInvoices.ts"],
      summary: "Sort overdue invoices first, in useInvoices.ts.",
      step: 3,
    };
    for (const e of [
      state("waiting", { needsApproval: approval, guest: { person: "Sam", sandbox: "guest" } }),
      question,
      { ...question, quickAnswers: undefined, target: undefined },
      state("conflict", { merge }),
      state("failed", { failure, message: "Step 2 broke the build" }),
    ]) {
      expect(RunEventSchema.safeParse(e).success).toBe(true);
    }
  });

  it("refuses a question with no text or too many quick answers, and a merge or failure on the wrong state", () => {
    expect(RunEventSchema.safeParse({ ...question, text: "  " }).success).toBe(false);
    expect(RunEventSchema.safeParse({ ...question, text: undefined }).success).toBe(false);
    expect(RunEventSchema.safeParse({ ...question, quickAnswers: ["1", "2", "3", "4", "5", "6", "7"] }).success).toBe(false);
    expect(RunEventSchema.safeParse({ ...question, questionId: "../q" }).success).toBe(false);
    expect(RunEventSchema.safeParse(state("running", { merge })).success).toBe(false);
    expect(RunEventSchema.safeParse(state("conflict", { failure })).success).toBe(false);
    expect(RunEventSchema.safeParse(state("conflict", { merge: { ...merge, theirs: undefined } })).success).toBe(false);
    expect(RunEventSchema.safeParse(state("failed", { failure: { ...failure, choices: [] } })).success).toBe(false);
    expect(RunEventSchema.safeParse(state("failed", { failure: { ...failure, choices: ["fix", "fix"] } })).success).toBe(false);
    expect(RunEventSchema.safeParse(state("failed", { failure: { ...failure, error: { message: " " } } })).success).toBe(false);
  });

  it("answers a question, and resolves a merge or a failure only with a choice that card offers", () => {
    const answer = answerRunCommand.request;
    expect(answer.safeParse({ runId: "r1", questionId: "q1", answer: "Only All" }).success).toBe(true);
    expect(answer.safeParse({ runId: "r1", questionId: "q1", answer: " " }).success).toBe(false);
    expect(answer.safeParse({ runId: "r1", answer: "Only All" }).success).toBe(false);
    const resolve = resolveRunCommand.request;
    for (const choice of ["keep-ours", "keep-theirs", "combine", "send-back"])
      expect(resolve.safeParse({ kind: "merge", runId: "r1", choice }).success).toBe(true);
    for (const choice of ["fix", "undo-step", "retry-from-last-good"]) expect(resolve.safeParse({ kind: "failure", runId: "r1", choice }).success).toBe(true);
    expect(resolve.safeParse({ kind: "merge", runId: "r1", choice: "overwrite" }).success).toBe(false);
    expect(resolve.safeParse({ kind: "merge", runId: "r1", choice: "fix" }).success).toBe(false);
    expect(resolve.safeParse({ kind: "failure", runId: "r1", choice: "keep-ours" }).success).toBe(false);
    expect(resolve.safeParse({ runId: "r1", choice: "fix" }).success).toBe(false);
    // Routed by the CLI's run desk, so both are in COMMANDS.
    expect(COMMANDS.filter((c) => c.name === "runs.answer" || c.name === "runs.resolve").map((c) => c.path)).toEqual(["/api/runs/answer", "/api/runs/resolve"]);
  });
});
