import { describe, expect, it } from "vitest";
import { approvalSummary, approvalTitle, parseApproval, sharedWords } from "./approval.js";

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

  it("says what it would do, from the reason that matters most", () => {
    const of = (o: object) => approvalTitle(parseApproval({ id: "j", ...o })!);
    expect(of({ reasons: ["files", "behaviour"], step: 3 })).toBe("This changes how it works, not only how it looks.");
    expect(of({ reasons: ["locked", "files"] })).toBe("This changes something you locked.");
    expect(of({ reasons: ["dependency"], dependencies: ["zod"] })).toBe("This adds zod to your project.");
    expect(of({ reasons: ["files"], files: ["a", "b"] })).toBe("This changes 2 files.");
  });

  it("gives the agent's own sentence, or nothing", () => {
    expect(approvalSummary(parseApproval({ id: "j", reasons: ["behaviour"], summary: "Sort overdue first.\n\nThe rule note" })!)).toBe("Sort overdue first.");
    expect(approvalSummary(parseApproval({ id: "j", reasons: ["files"] })!)).toBeNull();
  });

  it("asks where a change to a shared part goes, by its plain name", () => {
    const part = (name: string, places: number, pages: string[]) => ({ name, file: `src/${name}.tsx`, places, pages });
    const a = parseApproval({ id: "j", reasons: ["shared"], shared: [part("PageHeader", 4, ["/", "/a", "/b", "/c"]), { places: 2 }] })!;
    expect(approvalTitle(a)).toBe("Only here, or everywhere?");
    expect(sharedWords(a)).toBe("Page header is used in 4 places, on 4 pages.");
    expect(approvalTitle(parseApproval({ id: "j", reasons: ["shared"], shared: [], onlyHere: true })!)).toBe("This can't be changed only here.");
    // What changes how it works still comes first.
    expect(approvalTitle({ ...a, reasons: ["behaviour", "shared"] })).toBe("This changes how it works, not only how it looks.");
  });
});
