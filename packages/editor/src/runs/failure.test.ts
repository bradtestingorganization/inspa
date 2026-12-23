import { describe, expect, it } from "vitest";
import { ERROR_LINE_MAX, errorLine, failureKind, failureWhere, failureWords, fixPrompt, type FailureKind } from "./failure.js";

describe("a message that didn't work", () => {
  it("is told by what the server says, else by the error", () => {
    expect(failureKind({ kind: "auth", error: "Not logged in" })).toBe("auth");
    expect(failureKind({ kind: "other", reason: "timeout" })).toBe("timeout");
    expect(failureKind({ error: "Failed to fetch" })).toBe("lost");
    expect(failureKind({ kind: "other", error: "exited with code 1" })).toBe("crashed");
    expect(failureKind({ error: "Type error", held: true })).toBe("undone");
  });

  it("says one thing to do, in plain words", () => {
    const kinds: FailureKind[] = ["not-installed", "auth", "no-credit", "rate-limited", "model-unavailable", "offline", "timeout", "lost", "undone", "crashed"];
    for (const k of kinds) {
      const w = failureWords(k, "Codex");
      const text = `${w.title} ${w.todo} ${w.label}`;
      expect(text).not.toMatch(/\b(merge|branch|commit|ref|pull|push|PR|CLI|code|file|run|error|exit)\b|—/i);
      expect(text).not.toMatch(/Claude/);
    }
    expect(failureWords("auth")).toMatchObject({ next: "agents", label: "Sign in" });
    expect(failureWords("undone").next).toBe("fix");
  });

  it("says where the page is", () => {
    expect(failureWhere({})).toBe("Nothing changed.");
    expect(failureWhere({ held: true })).toBe("Your page is as it was.");
    expect(failureWhere({ left: ["src/billing/InvoiceTable.tsx"] })).toBe("It changed part of your app before it stopped.");
  });

  it("Fix it attaches the error to a new prompt", () => {
    expect(fixPrompt({ prompt: "Overdue rows louder", error: "TypeError: x\nstack" })).toBe('Fix this error from "Overdue rows louder": TypeError: x');
    expect(fixPrompt({ prompt: "Overdue rows louder" })).toBe('Fix what went wrong in "Overdue rows louder"');
    expect(errorLine(`\n${"x".repeat(400)}`)).toHaveLength(ERROR_LINE_MAX);
  });
});
