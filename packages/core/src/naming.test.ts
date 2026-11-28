import { describe, expect, it } from "vitest";
import { handoffTitle, slugify, stripOptionsRequest, truncateWords, variantCommitMessage } from "./naming.js";

describe("stripOptionsRequest (#193)", () => {
  it.each([
    ["Make the table denser, give me 3 options", "Make the table denser"],
    ["Give me 3 options for a bolder header", "a bolder header"],
    ["Bolder header, give me 3 options", "Bolder header"],
    ["Can you show me two variants of the empty state?", "the empty state?"],
    ["Make the CTA pop - 3 options", "Make the CTA pop"],
    ["Softer card shadows (3 variants)", "Softer card shadows"],
    ["Tighter sidebar spacing in 4 versions", "Tighter sidebar spacing"],
    ["Denser rows and give us a few options", "Denser rows"],
    ["Bigger totals. 3 different takes please.", "Bigger totals"],
    ["Show me some options for the header", "the header"],
  ])("%s → %s", (prompt, want) => {
    expect(stripOptionsRequest(prompt)).toBe(want);
  });

  it("keeps a count that is part of the design", () => {
    expect(stripOptionsRequest("Add two options to the plan picker")).toBe("Add two options to the plan picker");
    expect(stripOptionsRequest("Show 3 choices in the dropdown")).toBe("Show 3 choices in the dropdown");
  });

  it("uses the first line, and keeps a prompt that is only the ask", () => {
    expect(stripOptionsRequest("\n  Blue header \n more detail")).toBe("Blue header");
    expect(stripOptionsRequest("give me 3 options")).toBe("give me 3 options");
  });
});

describe("handoffTitle", () => {
  it("drops the ask and names the option", () => {
    expect(handoffTitle("Make the table denser, give me 3 options", "b")).toBe(
      "Make the table denser (Inspa handoff, option B)",
    );
    expect(handoffTitle("make the table denser")).toBe("Make the table denser");
  });

  it("stays within 72 chars, cut at a word", () => {
    const t = handoffTitle(`Make ${"the very long invoices table ".repeat(5)}denser, give me 3 options`, "a");
    expect(t.length).toBeLessThanOrEqual(72);
    expect(t).toMatch(/ [a-z]+… \(Inspa handoff, option A\)$/);
  });

  it("falls back for an empty prompt", () => {
    expect(handoffTitle("   ")).toBe("Inspa design handoff");
  });
});

describe("variantCommitMessage", () => {
  it("drops the ask", () => {
    expect(variantCommitMessage("Bolder header, give me 3 options", "c")).toBe("Bolder header (Inspa option C)");
  });
});

describe("slugify", () => {
  it.each([
    ["Make the table denser, give me 3 options", "make-the-table-denser"],
    ["Bolder header, give me 3 options", "bolder-header"],
    ["Give me 3 options for a bolder header", "a-bolder-header"],
    ["Make the invoices table denser and the status pills calmer, 3 options", "make-the-invoices-table-denser-and-the"],
    ["Ünïcode & symbols!!", "n-code-symbols"],
    ["", "variant"],
  ])("%s → %s", (prompt, want) => {
    const s = slugify(prompt);
    expect(s).toBe(want);
    expect(s.length).toBeLessThanOrEqual(40);
  });

  it("never ends mid-word unless one word is longer than the limit", () => {
    const full = "rearrange-the-dashboard-widgets-so-revenue-comes-first";
    const s = slugify("Rearrange the dashboard widgets so revenue comes first");
    expect(full.startsWith(s)).toBe(true);
    expect(full[s.length]).toBe("-");
    expect(slugify("a".repeat(60))).toBe("a".repeat(40));
  });
});

describe("truncateWords", () => {
  it("cuts at a word and adds an ellipsis", () => {
    expect(truncateWords("one two three four", 10)).toBe("one two…");
    expect(truncateWords("short", 10)).toBe("short");
  });
});
