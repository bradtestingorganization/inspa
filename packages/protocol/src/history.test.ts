import { describe, expect, it } from "vitest";
import { BehaviourChangeSchema, EditEventSchema, findCommand, StepAuthorSchema, StepVoteSchema } from "./index.js";

describe("step credit (#141)", () => {
  it("checks the author: person, agent and model, each optional", () => {
    expect(StepAuthorSchema.safeParse({ person: "Bea", agent: "claude", model: "claude-sonnet" }).success).toBe(true);
    expect(StepAuthorSchema.safeParse({ person: "Bea" }).success).toBe(true); // a direct write: no agent
    expect(StepAuthorSchema.safeParse({}).success).toBe(true);
    expect(StepAuthorSchema.safeParse({ person: 3 }).success).toBe(false);
  });

  it("checks the vote", () => {
    expect(StepVoteSchema.safeParse({ votes: 3, of: 4 }).success).toBe(true);
    expect(StepVoteSchema.safeParse({ votes: 3, of: 4, url: "https://example.com/r/1" }).success).toBe(true);
    expect(StepVoteSchema.safeParse({ votes: -1, of: 4 }).success).toBe(false);
    expect(StepVoteSchema.safeParse({ votes: 1.5, of: 4 }).success).toBe(false);
  });

  it("is carried by the session API's steps, and an old step without it still reads", () => {
    const get = findCommand("GET", "/api/session")!;
    const old = { n: 1, kind: "prompt", prompt: "calmer", model: "default", at: "2026-11-28T10:01:04.000Z" };
    const credited = { ...old, author: { person: "Bea", agent: "fake", model: "fake" }, vote: { votes: 2, of: 3 } };
    const session = (step: unknown) => ({ session: { id: "s1", name: "S", cur: 1, steps: [{ n: 0, kind: "manual", at: old.at }, step] } });
    expect(get.response.safeParse(session(old)).success).toBe(true);
    expect(get.response.safeParse(session(credited)).success).toBe(true);
    expect(get.response.safeParse(session({ ...old, author: { agent: 7 } })).success).toBe(false);
  });

  it("lets record_step name the outside agent and its model", () => {
    const post = findCommand("POST", "/api/session/checkpoint")!;
    expect(post.request.safeParse({ summary: "Denser rows", agent: "claude", model: "claude-sonnet-4-5" }).success).toBe(true);
    expect(post.request.safeParse({ summary: "Denser rows", agent: null }).success).toBe(true);
    expect(post.request.safeParse({ summary: "Denser rows", agent: 1 }).success).toBe(false);
  });
});

describe("behaviour change (#239)", () => {
  it("is carried by a step and by the edit's done event, and a visual step has none", () => {
    const flag = { reasons: ['src/InvoiceTable.tsx: sorting/logic: "const rows = sortBy(invoices, (i) => !i.overdue)"'] };
    expect(BehaviourChangeSchema.safeParse(flag).success).toBe(true);
    expect(BehaviourChangeSchema.safeParse({ reasons: "sorting" }).success).toBe(false);
    const get = findCommand("GET", "/api/session")!;
    const step = { n: 1, kind: "prompt", prompt: "overdue first", at: "2026-11-28T10:01:04.000Z" };
    const session = (s: unknown) => ({ session: { id: "s1", name: "S", cur: 1, steps: [{ n: 0, kind: "manual", at: step.at }, s] } });
    expect(get.response.safeParse(session({ ...step, behaviourChange: flag })).success).toBe(true);
    expect(get.response.safeParse(session(step)).success).toBe(true);
    expect(get.response.safeParse(session({ ...step, behaviourChange: { reasons: [1] } })).success).toBe(false);
    const done = { type: "done", jobId: "j1", files: ["src/InvoiceTable.tsx"], summary: "ok", durationMs: 5 };
    expect(EditEventSchema.safeParse({ ...done, behaviourChange: flag }).success).toBe(true);
    expect(EditEventSchema.safeParse(done).success).toBe(true);
  });
});
