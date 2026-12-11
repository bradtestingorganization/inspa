// RN-3 the Waiting card (master doc › E11 Runs): a run another run's lease holds says whose run holds what it needs;
// a run waiting on a person (a question, an approval) is never drawn as one.
import { describe, expect, it } from "vitest";
import type { Run } from "./store.js";
import { isHeldWait, WAITING_FALLBACK, waitingLine } from "./waiting.js";

const run = (state: Run["state"], extra: Partial<Run> = {}): Run => ({ id: "r", prompt: "Tighter rows", state, by: "me", at: 1000, ...extra });
const wait = { runId: "r0", holder: "Maya's run", scope: "InvoiceTable.tsx" };
const GIT_WORDS = /\b(merge|branch|commit|ref|pull|push|PR|worktree|lease)\b/i;

describe("RN-3 Waiting card", () => {
  it("a queued run held by another run's lease names the holder and what it holds", () => {
    const r = run("queued", { waitingOn: wait });
    expect(isHeldWait(r)).toBe(true);
    expect(waitingLine(r)).toBe("Maya's run holds InvoiceTable.tsx.");
  });
  it("a draft file's card names no file (SY-3)", () => {
    expect(waitingLine(run("queued", { waitingOn: wait }), true)).toBe("Maya's run holds what it needs.");
  });
  it("a plain queued run is not waiting on anyone: it keeps the queued card", () => {
    expect(isHeldWait(run("queued"))).toBe(false);
    expect(waitingLine(run("queued"))).toBeNull();
  });
  it("a run waiting on a question, an approval, a plan or options is the designer's, never the Waiting card", () => {
    const question = { id: "q", text: "Which color?" };
    const needs = { kind: "approval" as const, id: "h", reasons: ["behaviour" as const] };
    expect(isHeldWait(run("waiting", { question }))).toBe(false);
    expect(isHeldWait(run("waiting", { needs }))).toBe(false);
    expect(isHeldWait(run("waiting", { plan: { steps: ["a"], files: [], components: [], tokens: [], questions: [] } }))).toBe(false);
    expect(waitingLine(run("waiting", { question }))).toBeNull();
  });
  it("a waiting run with nothing named says another run holds what it needs", () => {
    expect(waitingLine(run("waiting"))).toBe(WAITING_FALLBACK);
    expect(waitingLine(run("queued", { waitingOn: { holder: " ", scope: "x" } }))).toBe(WAITING_FALLBACK);
  });
  it("a running or ended run is not waiting, even with a stale waitingOn", () => {
    for (const s of ["running", "landing", "landed", "failed", "stopped", "conflict"] as const) expect(isHeldWait(run(s, { waitingOn: wait }))).toBe(false);
  });
  it("no git words on the line", () => {
    for (const simple of [false, true]) expect(waitingLine(run("queued", { waitingOn: wait }), simple)).not.toMatch(GIT_WORDS);
    expect(WAITING_FALLBACK).not.toMatch(GIT_WORDS);
  });
});
