import { describe, expect, it } from "vitest";
import { COMMANDS, FollowUpRunRequestSchema, followUpRunCommand, RunRecordSchema, RunStateSchema } from "../index.js";

describe("runs.followUp (#197)", () => {
  const parent = "6f1c2a9e-0b7d-4c55-9a1e-2f3b4c5d6e7f";
  const run = {
    id: "7a2d3b0f-1c8e-4d66-8b2f-3a4c5d6e7f80",
    author: { person: "ana", agent: "claude", model: "claude-sonnet-4-5" },
    prompt: "tighter",
    targets: ["src/App.tsx:7:7"],
    marks: [],
    scope: { files: ["src/App.tsx"], elements: ["src/App.tsx:7:7"] },
    lane: "main",
    state: "queued",
    queuedAt: "2026-12-12T22:00:00.000Z",
    parentRunId: parent,
  };

  it("takes a run id, a prompt, and optional marks and mentions", () => {
    expect(followUpRunCommand.name).toBe("runs.followUp");
    expect(FollowUpRunRequestSchema.safeParse({ runId: parent, prompt: "tighter" }).success).toBe(true);
    const marks = [{ n: 1, kind: "box", src: "src/Footer.tsx:3:1" }];
    const mentions = { tokens: [{ name: "--space-2", value: "8px" }], components: [{ name: "Card", file: "src/Card.tsx", line: 4 }] };
    expect(FollowUpRunRequestSchema.safeParse({ runId: parent, prompt: "now the footer too", marks, mentions }).success).toBe(true);
    expect(FollowUpRunRequestSchema.safeParse({ runId: parent, prompt: "   " }).success).toBe(false);
    expect(FollowUpRunRequestSchema.safeParse({ runId: "../x", prompt: "tighter" }).success).toBe(false);
    expect(FollowUpRunRequestSchema.safeParse({ prompt: "tighter" }).success).toBe(false);
  });

  it("answers with the new run, which names its parent", () => {
    expect(followUpRunCommand.response.safeParse({ ok: true, run }).success).toBe(true);
    const { parentRunId: _p, ...orphan } = run;
    expect(followUpRunCommand.response.safeParse({ ok: true, run: orphan }).success).toBe(false);
    // A queued follow-up has no base yet; a ready one has.
    expect(followUpRunCommand.response.safeParse({ ok: true, run: { ...run, state: "running", base: "abc123" } }).success).toBe(true);
  });

  it("the run record takes parentRunId as optional, and the doc's states", () => {
    const { parentRunId: _p, ...plain } = run;
    expect(RunRecordSchema.safeParse(plain).success).toBe(true);
    expect(RunRecordSchema.safeParse(run).success).toBe(true);
    expect(RunStateSchema.options).toEqual(["queued", "waiting", "running", "landing", "landed", "conflict", "failed", "stopped"]);
    expect(RunRecordSchema.safeParse({ ...run, state: "done" }).success).toBe(false);
  });

  it("is not listed in COMMANDS until the CLI serves its route (#13)", () => {
    expect(COMMANDS.some((c) => c.name === "runs.followUp")).toBe(false);
  });
});
