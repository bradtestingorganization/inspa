// SY-3: a draft file's runs (master doc › E11 Runs, the Simple column; E14 SY-3 Runs row): a line says "Working…"
// and "Needs you", Landed today is one list newest first, cards and the hold chip name no file, step or cost.
import { describe, expect, it } from "vitest";
import { allowLabel, approvalTitle, type Approval } from "./approval.js";
import { failureWhere, TRIED_FIX_LINE, triedFixLine, TRYING_FIX } from "./failure.js";
import { holdChip } from "./hold-geometry.js";
import { canResend, lineWord, runMeta, segments, simpleList, type Run } from "./store.js";

const run = (id: string, state: Run["state"], extra: Partial<Run> = {}): Run => ({ id, prompt: id, state, by: "me", at: 1000, ...extra });
const GIT_WORDS = /\b(merge|branch|commit|ref|pull|push|PR)\b/i;

describe("draft file runs (SY-3)", () => {
  it("a line says Working… and Needs you, with no step segments (V3-09 RN-3)", () => {
    const needs = { kind: "approval" as const, id: "h", reasons: ["behaviour" as const] };
    expect(lineWord(run("a", "running", { step: 2, parts: 3 }), true)).toBe("Working…");
    expect(lineWord(run("c", "queued"), true)).toBe("Queued");
    expect(lineWord(run("d", "running", { needs }), true)).toBe("Needs you");
    expect(segments(run("a", "running", { step: 2, parts: 3 }), true)).toEqual([]);
    // Repo files keep their step.
    expect(lineWord(run("a", "running", { step: 2, parts: 3 }))).toBe("Working, step 2 of 3");
  });
  it("RN-3: a landing run's line says Landing; a draft file's still says Working…", () => {
    expect(lineWord(run("a", "landing", { step: 2, parts: 3 }))).toBe("Landing");
    expect(lineWord(run("a", "landing", { step: 2, parts: 3 }), true)).toBe("Working…");
  });
  it("a landing or a failure says so in a word", () => {
    expect(lineWord(run("a", "landed", { endedAt: 1500 }), true)).toBe("Landed");
    expect(lineWord(run("a", "failed", { endedAt: 1500 }), true)).toBe("Didn't land");
  });
  it("the tray is one list, newest first, of today's runs", () => {
    const now = Date.parse("2026-11-30T12:00:00Z");
    const runs = [
      run("old-landed", "landed", { at: now - 5000, endedAt: now - 4000 }),
      run("queued", "queued", { at: now - 1000 }),
      run("running", "running", { at: now - 3000 }),
      // A run that didn't land is in the list too: its card is where Fix it and Undo are.
      run("failed", "failed", { at: now - 2000, endedAt: now - 1500 }),
      run("yesterday", "landed", { at: now - 86_400_000 * 2, endedAt: now - 86_400_000 * 2 }),
    ];
    expect(simpleList(runs, "everyone", "me", now).map((r) => r.id)).toEqual(["queued", "failed", "running", "old-landed"]);
    expect(simpleList(runs, "mine", "someone else", now)).toEqual([]);
  });
  it("cards name who and the agent, never the file, step or cost", () => {
    const r = run("a", "running", { agent: "Claude Code", file: "InvoiceTable.tsx", step: 2, parts: 3, cost: 0.04 });
    expect(runMeta(r, "me", true)).toBe("You · Claude Code");
    expect(runMeta(r, "me")).toBe("You · Claude Code · InvoiceTable.tsx · step 2 of 3");
  });
  it("the failure card says the page changed, not which files", () => {
    const r = { left: ["src/billing/InvoiceTable.tsx"] };
    expect(failureWhere(r, true)).toBe("It changed part of the page before it stopped.");
    expect(failureWhere(r)).toContain("InvoiceTable.tsx");
    expect(failureWhere({}, true)).toBe("Nothing changed. You're still on the last good step.");
  });
  it("after the agent's own one fix, the failure card says so in one plain sentence", () => {
    expect(triedFixLine({ triedFix: true })).toBe(TRIED_FIX_LINE);
    expect(triedFixLine({})).toBeNull();
    expect(`${TRIED_FIX_LINE} ${TRYING_FIX}`).not.toMatch(GIT_WORDS);
  });
  it("the hold chip says Working on the element, with no file or step", () => {
    const r = run("a", "running", { agent: "Claude Code", file: "InvoiceTable.tsx", step: 2, parts: 3 });
    expect(holdChip(r, { name: "the table" }, "me", true)).toEqual({ agent: "Claude Code", rest: "You · Working on the table", avatar: null });
    expect(holdChip(r, { name: "the table" }, "me").rest).toBe("You · InvoiceTable.tsx · step 2 of 3");
  });
  it("no git words in any of it", () => {
    const lines = [run("a", "running"), run("b", "failed", { endedAt: 1500 }), run("c", "landed"), run("d", "stopped"), run("e", "queued")];
    const words = [...lines.map((r) => lineWord(r, true)), failureWhere({ left: ["a.tsx"] }, true)].join(" ");
    expect(words).not.toMatch(GIT_WORDS);
  });
  it("the approval card asks in plain words, with no step (E11 RN-5 Simple)", () => {
    const a = (reasons: Approval["reasons"]): Approval => ({ kind: "approval", id: "h", reasons, step: 3, files: ["a.tsx", "b.tsx"] });
    expect(approvalTitle(a(["behaviour"]), true)).toBe("Is it OK if it also changes how this works?");
    expect(approvalTitle(a(["locked"]), true)).toBe("Is it OK if it changes a locked element?");
    expect(approvalTitle(a(["dependency"]), true)).toBe("Is it OK if it adds something new to the project?");
    expect(approvalTitle(a(["files"]), true)).toBe("Is it OK if it changes this many places?");
    expect(allowLabel(a(["behaviour"]), true)).toBe("Allow it");
    // Repo files keep their wording.
    expect(approvalTitle(a(["behaviour"]))).toBe("Step 3 changes behaviour");
    expect(allowLabel(a(["behaviour"]))).toBe("Allow step 3");
    for (const r of ["behaviour", "locked", "dependency", "files"] as const) {
      expect(approvalTitle(a([r]), true)).not.toMatch(/step|\.tsx|\b\d+\b/i);
      expect(approvalTitle(a([r]), true)).not.toMatch(GIT_WORDS);
    }
  });
});

describe("canResend (#609's refusals)", () => {
  it("is true without a canRetry, and follows it when the host has one", () => {
    expect(canResend({}, "a")).toBe(true);
    expect(canResend({ canRetry: (id) => id === "a" }, "a")).toBe(true);
    expect(canResend({ canRetry: (id) => id === "a" }, "b")).toBe(false);
  });
});
