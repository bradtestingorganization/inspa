import { describe, expect, it } from "vitest";
import { isA11yFacts, nameText, regression, summarize } from "./a11yModel.js";
import type { A11yFacts } from "./protocol.js";

const TOKENS = [
  { name: "--color-accent", value: "#2b59ff", file: "t.css" },
  { name: "--color-accent-contrast", value: "#ffffff", file: "t.css" },
  { name: "--color-ink", value: "#0e0f12", file: "t.css" },
  { name: "--color-surface-muted", value: "#f4f5f7", file: "t.css" },
];

const FACTS: A11yFacts = {
  color: "rgb(255, 255, 255)",
  backgrounds: ["rgba(0, 0, 0, 0)", "rgb(43, 89, 255)"],
  fontSize: "14px",
  fontWeight: "500",
  name: "Pay",
  nameFrom: "contents",
  role: "button",
  missingLabel: false,
  focusable: true,
  tabIndex: 0,
};

describe("a11yModel (#281)", () => {
  it("summarizes a passing element: tokens of both colours, no suggestions", () => {
    const s = summarize(FACTS, TOKENS);
    expect(s.contrast?.aa).toBe(true);
    expect(s.colorTokens).toEqual(["--color-accent-contrast"]);
    expect(s.backgroundTokens).toEqual(["--color-accent"]);
    expect(s.suggestColor).toEqual([]);
  });

  it("resolves a translucent background against the parent before naming its token", () => {
    const s = summarize({ ...FACTS, color: "rgb(14, 15, 18)", backgrounds: ["rgba(255, 255, 255, 0)", "#f4f5f7"] }, TOKENS);
    expect(s.backgroundTokens).toEqual(["--color-surface-muted"]);
  });

  it("suggests passing text colours and backgrounds when failing", () => {
    const s = summarize({ ...FACTS, color: "rgb(43, 89, 255)" }, TOKENS);
    expect(s.contrast?.aa).toBe(false);
    expect(s.suggestColor.map((x) => x.token)).toContain("--color-accent-contrast");
    expect(s.suggestBackground.length).toBeGreaterThan(0);
  });

  it("detects a regression between before and after facts", () => {
    expect(regression(FACTS, { ...FACTS, color: "rgb(43, 89, 255)" })?.fails).toBe("AA");
    expect(regression(FACTS, FACTS)).toBeNull();
    expect(regression(undefined, FACTS)).toBeNull();
  });

  it("validates facts from a message and words the name", () => {
    expect(isA11yFacts(FACTS)).toBe(true);
    expect(isA11yFacts({ color: 1 })).toBe(false);
    expect(isA11yFacts({ ...FACTS, backgrounds: [1] })).toBe(false);
    expect(nameText(FACTS)).toBe("Pay");
    expect(nameText({ ...FACTS, name: "", missingLabel: true })).toBe("Missing label");
  });
});
