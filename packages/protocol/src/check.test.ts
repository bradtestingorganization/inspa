import { describe, expect, it } from "vitest";
import { CHECK_FINDING_KINDS, CheckResultSchema, OnSystemScoreSchema, RunCardSchema, RunEventSchema, StepCheckSchema } from "./index.js";

const offToken = {
  kind: "off-token",
  message: "#d92d20 is not a token; use var(--color-danger)",
  file: "src/StatusPill.tsx",
  line: 12,
  value: "#d92d20",
  suggestion: "--color-danger",
  blocking: true,
};
const failed = { attempt: 1, passed: false, findings: [offToken], rendered: false, score: { tokens: 3, components: 0, raw: 1, share: 0.75 }, durationMs: 41 };
const fixed = {
  attempt: 2,
  passed: true,
  findings: [],
  rendered: true,
  shots: [{ frame: "Invoices", state: "Empty", size: "sm", path: ".inspa/checks/r1/invoices-empty-sm.png" }],
  score: { tokens: 4, components: 0, raw: 0, share: 1 },
  durationMs: 380,
};

describe("check pass schemas (#444, RN-11, RN-12)", () => {
  it("names the board's Look list", () => {
    expect(CHECK_FINDING_KINDS).toEqual(["off-token", "contrast", "overflow", "console", "layout-shift", "critic"]);
  });

  it("takes a failed first look and a passing retry", () => {
    expect(CheckResultSchema.safeParse(failed).success).toBe(true);
    expect(CheckResultSchema.safeParse(fixed).success).toBe(true);
    expect(StepCheckSchema.safeParse({ result: fixed, first: failed, retried: true, marked: false }).success).toBe(true);
    expect(StepCheckSchema.safeParse({ result: { ...failed, attempt: 2 }, first: failed, retried: true, marked: true }).success).toBe(true);
  });

  it("refuses a result whose passed disagrees with its blocking findings, and a third attempt", () => {
    expect(CheckResultSchema.safeParse({ ...failed, passed: true }).success).toBe(false);
    expect(CheckResultSchema.safeParse({ ...fixed, findings: [{ ...offToken, blocking: false }] }).success).toBe(true);
    expect(CheckResultSchema.safeParse({ ...fixed, attempt: 3 }).success).toBe(false);
    expect(CheckResultSchema.safeParse({ ...failed, findings: [{ ...offToken, message: "two\nlines" }] }).success).toBe(false);
  });

  it("refuses a step that says it was retried without a first look, or is marked while it passes", () => {
    expect(StepCheckSchema.safeParse({ result: fixed, retried: true, marked: false }).success).toBe(false);
    expect(StepCheckSchema.safeParse({ result: fixed, retried: false, marked: true }).success).toBe(false);
    expect(StepCheckSchema.safeParse({ result: fixed, first: fixed, retried: true, marked: false }).success).toBe(false);
  });

  it("scores with a share only when values changed", () => {
    expect(OnSystemScoreSchema.safeParse({ tokens: 0, components: 0, raw: 0 }).success).toBe(true);
    expect(OnSystemScoreSchema.safeParse({ tokens: 0, components: 0, raw: 0, share: 1 }).success).toBe(false);
    expect(OnSystemScoreSchema.safeParse({ tokens: 2, components: 1, raw: 1 }).success).toBe(false);
  });

  it("carries a look in run.check, retrying only after a failed first look", () => {
    const base = { type: "run.check", runId: "r1", at: "t" };
    expect(RunEventSchema.safeParse({ ...base, check: failed, retrying: true }).success).toBe(true);
    expect(RunEventSchema.safeParse({ ...base, check: fixed }).success).toBe(true);
    expect(RunEventSchema.safeParse({ ...base, check: fixed, retrying: true }).success).toBe(false);
    expect(RunEventSchema.safeParse({ ...base, check: fixed, marked: true }).success).toBe(false);
    expect(RunEventSchema.safeParse({ ...base, check: { ...failed, attempt: 2 }, marked: true }).success).toBe(true);
  });

  it("puts the last look and the score on the run card", () => {
    const card = {
      id: "r1",
      prompt: "Overdue rows louder",
      author: { agent: "claude" },
      state: "landed",
      check: { attempt: 2, passed: true, blocking: 0 },
      score: { tokens: 4, components: 0, raw: 0, share: 1 },
      createdAt: "t",
      updatedAt: "t",
    };
    expect(RunCardSchema.safeParse(card).success).toBe(true);
  });
});
