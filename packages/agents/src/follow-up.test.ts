/** Follow up on a run (#197): what a follow-up inherits, where it starts, and what its agent is told. */
import { describe, expect, it } from "vitest";
import type { EditTask } from "./adapter.js";
import { FollowUpError, followUpBase, followUpContext, followUpHistory, planFollowUp, type ParentRun } from "./follow-up.js";
import { buildEditPrompt } from "./prompt.js";

const parent = (over: Partial<ParentRun> = {}): ParentRun => ({
  id: "run-a",
  sessionId: "s1",
  author: { person: "ana", agent: "claude", model: "claude-sonnet-4-5" },
  prompt: "make the header calmer",
  targets: ["src/App.tsx:7:7", "src/Footer.tsx:3:1"],
  component: "App",
  scope: { files: ["src/App.tsx", "src/Footer.tsx"], elements: ["src/App.tsx:7:7"] },
  lane: "main",
  state: "landed",
  base: "base-sha",
  head: "run-head-sha",
  landedHead: "landed-sha",
  steps: [{ files: ["src/App.tsx"], summary: "Softer header colour and more spacing" }],
  ...over,
});

describe("planFollowUp", () => {
  it("inherits targets, scope, author, model and lane, and starts from the parent's landed head", () => {
    const plan = planFollowUp(parent(), { prompt: "  tighter  " });
    expect(plan).toMatchObject({
      parentRunId: "run-a",
      sessionId: "s1",
      prompt: "tighter",
      author: { person: "ana", agent: "claude", model: "claude-sonnet-4-5" },
      targets: ["src/App.tsx:7:7", "src/Footer.tsx:3:1"],
      scope: { files: ["src/App.tsx", "src/Footer.tsx"], elements: ["src/App.tsx:7:7"] },
      lane: "main",
      state: "ready",
      base: "landed-sha",
    });
  });

  it("does not share the parent's arrays", () => {
    const p = parent();
    const plan = planFollowUp(p, { prompt: "tighter" });
    plan.targets.push("x");
    plan.scope.files.push("y");
    expect(p.targets).toHaveLength(2);
    expect(p.scope.files).toHaveLength(2);
  });

  it("carries marks and mentions of the follow-up itself", () => {
    const marks = [{ n: 1, kind: "box" as const, src: "src/Footer.tsx:3:1" }];
    const mentions = { tokens: [{ name: "--space-2", value: "8px" }], components: [] };
    const plan = planFollowUp(parent(), { prompt: "now the footer too", marks, mentions });
    expect(plan.marks).toEqual(marks);
    expect(plan.mentions).toEqual(mentions);
    expect("marks" in planFollowUp(parent(), { prompt: "x", marks: [] })).toBe(false);
  });

  it("queues behind a parent that is still going, with no base yet", () => {
    for (const state of ["queued", "waiting", "running", "landing"] as const) {
      const plan = planFollowUp(parent({ state, landedHead: undefined }), { prompt: "tighter" });
      expect(plan.state, state).toBe("queued");
      expect(plan.base, state).toBeUndefined();
    }
  });

  it("starts from the run's head ref after a conflict or a stop", () => {
    expect(followUpBase(parent({ state: "conflict", landedHead: undefined }))).toBe("run-head-sha");
    expect(followUpBase(parent({ state: "stopped", landedHead: undefined }))).toBe("run-head-sha");
    // Stopped before its first step: it has no commits of its own, so its base.
    expect(followUpBase(parent({ state: "stopped", head: undefined, landedHead: undefined, steps: [] }))).toBe("base-sha");
  });

  it("refuses a failed parent and an empty prompt", () => {
    expect(() => planFollowUp(parent({ state: "failed" }), { prompt: "tighter" })).toThrow(FollowUpError);
    expect(() => planFollowUp(parent({ state: "conflict", head: undefined }), { prompt: "x" })).toThrow(/nothing to follow up on/);
    try {
      planFollowUp(parent(), { prompt: "   " });
      expect.unreachable();
    } catch (e) {
      expect((e as FollowUpError).reason).toBe("invalid-request");
    }
  });
});

describe("followUpHistory", () => {
  it("is the parent's prompt with its step's files and summary", () => {
    expect(followUpHistory(parent())).toEqual([
      { prompt: "make the header calmer", src: "src/App.tsx:7:7", component: "App", files: ["src/App.tsx"], summary: "Softer header colour and more spacing" },
    ]);
  });

  it("lists several steps newest first, and a run with no step by its prompt alone", () => {
    const two = followUpHistory(
      parent({
        steps: [
          { files: ["a.tsx"], summary: "first" },
          { files: ["b.tsx"], summary: "second" },
        ],
      }),
    );
    expect(two.map((s) => [s.prompt, s.summary])).toEqual([
      ["make the header calmer (step 2 of 2)", "second"],
      ["make the header calmer (step 1 of 2)", "first"],
    ]);
    expect(followUpHistory(parent({ steps: [] }))).toEqual([{ prompt: "make the header calmer", src: "src/App.tsx:7:7", component: "App", files: [] }]);
  });

  it("keeps diffs within the history budget", () => {
    const diff = "+x\n".repeat(4000);
    const [step] = followUpHistory(parent({ steps: [{ files: ["a.tsx"], summary: "s", diffs: [{ file: "a.tsx", diff }] }] }), 600);
    expect(Buffer.byteLength(step!.diff ?? "")).toBeLessThan(600);
  });

  it("puts the parent's prompt and step summary in the follow-up's prompt", () => {
    const plan = planFollowUp(parent(), { prompt: "tighter" });
    const prompt = buildEditPrompt({ prompt: plan.prompt, context: { target: { file: "src/App.tsx", line: 7, column: 7 } }, history: plan.history });
    expect(prompt).toContain("Designer's request: tighter");
    expect(prompt).toContain('"make the header calmer"');
    expect(prompt).toContain("Result: Softer header colour and more spacing");
  });
});

describe("followUpContext", () => {
  it("resumes the warm Claude conversation while it is alive, else sends the history", () => {
    expect(followUpContext("claude", { alive: true, tokensChanged: false })).toEqual({ kind: "warm", tokensChanged: false });
    expect(followUpContext("claude", { alive: true, tokensChanged: true })).toEqual({ kind: "warm", tokensChanged: true });
    expect(followUpContext("claude", { alive: false, tokensChanged: false })).toEqual({ kind: "history" });
    expect(followUpContext("claude", undefined)).toEqual({ kind: "history" });
    for (const agent of ["openai", "cursor", "fake"]) expect(followUpContext(agent, { alive: true, tokensChanged: false })).toEqual({ kind: "history" });
  });

  it("a warm follow-up does not resend unchanged tokens", () => {
    const task: EditTask = {
      prompt: "tighter",
      context: { target: { file: "src/App.tsx", line: 7 }, tokens: [{ name: "--space-2", value: "8px" }] },
    };
    const ctx = followUpContext("claude", { alive: true, tokensChanged: false });
    const warm = buildEditPrompt(task, ctx.kind === "warm" ? { followUp: { tokensChanged: ctx.tokensChanged } } : {});
    expect(warm).not.toContain("--space-2");
    expect(buildEditPrompt(task, { followUp: { tokensChanged: true } })).toContain("--space-2");
  });
});
