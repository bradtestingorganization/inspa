// SY-3: a draft file's runs (master doc › E11 Runs, the Simple column; E14 SY-3 Runs row): the pill says "Working…"
// and "Needs you", the tray is one list newest first, cards and the hold chip name no file, step or cost.
import { describe, expect, it } from "vitest";
import { allowLabel, approvalTitle, type Approval } from "./approval.js";
import { failureWhere, TRIED_FIX_LINE, triedFixLine, TRYING_FIX } from "./failure.js";
import { holdChip } from "./hold-geometry.js";
import { canResend, pillCounts, pillParts, runMeta, simpleList, type Run } from "./store.js";

const run = (id: string, state: Run["state"], extra: Partial<Run> = {}): Run => ({ id, prompt: id, state, by: "me", at: 1000, ...extra });
const GIT_WORDS = /\b(merge|branch|commit|ref|pull|push|PR)\b/i;

describe("draft file runs (SY-3)", () => {
  it("the pill says Working… and Needs you, with no counts", () => {
    const needs = { kind: "approval" as const, id: "h", reasons: ["behaviour" as const] };
    const runs = [run("a", "running"), run("b", "running"), run("c", "queued"), run("d", "running", { needs })];
    const c = pillCounts({ runs, paused: true }, 2000);
    expect(pillParts(c, true).map((p) => p.text)).toEqual(["Working…", "Needs you"]);
    // Repo files keep their counts.
    expect(pillParts(c).map((p) => p.text)).toEqual(["2 running", "1 queued, paused", "1 needs you"]);
  });
  it("a landing or a failure has no count either", () => {
    expect(pillParts(pillCounts({ runs: [run("a", "landed", { endedAt: 1500 })], paused: false }, 2000), true).map((p) => p.text)).toEqual(["✓ Landed"]);
    expect(pillParts(pillCounts({ runs: [run("a", "failed", { endedAt: 1500 })], paused: false }, 2000), true).map((p) => p.text)).toEqual(["! Didn't land"]);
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
    const c = pillCounts({ runs: [run("a", "running"), run("b", "failed", { endedAt: 1500 })], paused: false }, 2000);
    const words = [...pillParts(c, true).map((p) => p.text), failureWhere({ left: ["a.tsx"] }, true)].join(" ");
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
