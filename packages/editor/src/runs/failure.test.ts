import { describe, expect, it } from "vitest";
import { ERROR_LINE_MAX, errorLine, failureTitle, failureWhere, fixPrompt } from "./failure.js";

describe("RN-10 failure words", () => {
  it("names the step only when the engine sent one", () => {
    expect(failureTitle({})).toBe("This step didn't land");
    expect(failureTitle({ step: 2 })).toBe("Step 2 didn't land");
  });

  it("draws the error's first non-empty line, cut to the max", () => {
    expect(errorLine("\n  TypeError: x is undefined\n    at InvoiceTable.tsx:42")).toBe("TypeError: x is undefined");
    expect(errorLine(undefined)).toBe("");
    const long = errorLine("e".repeat(400));
    expect(long).toHaveLength(ERROR_LINE_MAX);
    expect(long.endsWith("…")).toBe(true);
  });

  it("says the session is on the last good step when nothing changed, and names what did otherwise", () => {
    expect(failureWhere({})).toBe("Nothing changed. You're still on the last good step.");
    expect(failureWhere({ left: ["src/billing/InvoiceTable.tsx"] })).toBe("It changed InvoiceTable.tsx before it stopped.");
    expect(failureWhere({ left: ["a/A.tsx", "b/B.tsx", "c/C.tsx", "d/D.tsx"] })).toBe("It changed A.tsx, B.tsx and 2 more before it stopped.");
  });

  it("Fix it attaches the error to a new prompt", () => {
    expect(fixPrompt({ prompt: "Overdue rows louder", error: "TypeError: x\nstack" })).toBe('Fix this error from "Overdue rows louder": TypeError: x');
    expect(fixPrompt({ prompt: "Overdue rows louder" })).toBe('Fix what went wrong in "Overdue rows louder"');
  });

  it("never uses git words", () => {
    const words = [failureTitle({ step: 3 }), failureWhere({}), failureWhere({ left: ["x.tsx"] }), fixPrompt({ prompt: "p", error: "e" })].join(" ");
    expect(words).not.toMatch(/\b(merge|branch|commit|ref|pull|push|PR)\b/i);
  });
});
