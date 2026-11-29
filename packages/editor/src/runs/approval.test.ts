import { describe, expect, it } from "vitest";
import { allowLabel, approvalRule, approvalSummary, approvalTitle, parseApproval, pinPlace } from "./approval.js";

describe("RN-5 approval card words", () => {
  it("parses done.needsApproval and drops the ref and anything malformed", () => {
    const a = parseApproval({
      id: "j1",
      ref: "refs/inspa/runs/j1",
      reasons: ["behaviour", "nope"],
      maxFiles: 5,
      step: 3,
      files: ["src/a.ts", 4],
      summary: "Sort first.\n\nVisual only…",
    });
    expect(a).toEqual({
      kind: "approval",
      id: "j1",
      reasons: ["behaviour"],
      maxFiles: 5,
      step: 3,
      files: ["src/a.ts"],
      summary: "Sort first.\n\nVisual only…",
    });
    expect(JSON.stringify(a)).not.toContain("refs/");
    expect(parseApproval({ id: "j1", reasons: [] })).toBeNull();
    expect(parseApproval({ reasons: ["files"] })).toBeNull();
    expect(parseApproval(undefined)).toBeNull();
  });

  it("names the step and the rule, as E11 draws it", () => {
    const a = parseApproval({ id: "j", reasons: ["behaviour"], step: 3, summary: "Sort overdue invoices first, in useInvoices.ts.\n\nThe rule note" })!;
    expect(approvalTitle(a)).toBe("Step 3 changes behaviour");
    expect(approvalSummary(a)).toBe("Sort overdue invoices first, in useInvoices.ts.");
    expect(approvalRule(a)).toBe("Visual only is on.");
    expect(allowLabel(a)).toBe("Allow step 3");
  });

  it("falls back without a plan step, and words the other rules", () => {
    expect(approvalTitle(parseApproval({ id: "j", reasons: ["files"], files: ["a", "b"] })!)).toBe("This step changes 2 files");
    expect(approvalTitle(parseApproval({ id: "j", reasons: ["dependency"], dependencies: ["zod"] })!)).toBe("This step adds zod");
    expect(approvalTitle(parseApproval({ id: "j", reasons: ["locked", "files"] })!)).toBe("This step changes a locked element");
    expect(approvalRule(parseApproval({ id: "j", reasons: ["files"], maxFiles: 5 })!)).toBe("More than 5 files ask first.");
    expect(allowLabel(parseApproval({ id: "j", reasons: ["files"] })!)).toBe("Allow it");
    expect(approvalSummary(parseApproval({ id: "j", reasons: ["files"] })!)).toBeNull();
  });

  it("pins the card 12 px right of the element, or left of it when the right has no room", () => {
    const layer = { width: 1200, height: 800 };
    expect(pinPlace({ x: 100, y: 200, width: 80 }, layer)).toEqual({ x: 192, y: 200 });
    expect(pinPlace({ x: 900, y: 200, width: 100 }, layer)).toEqual({ x: 900 - 12 - 300, y: 200 });
    expect(pinPlace({ x: 900, y: -50, width: 100 }, layer).y).toBe(12);
  });

  it("never uses git words", () => {
    const a = parseApproval({ id: "j", reasons: ["behaviour", "files", "dependency", "locked"], dependencies: ["a", "b"] })!;
    for (const s of [approvalTitle(a), approvalRule(a), allowLabel(a)]) expect(s).not.toMatch(/\b(merge|branch|commit|ref|pull|push)\b/i);
  });
});
