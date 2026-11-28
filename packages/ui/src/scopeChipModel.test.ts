/** Scope chip (#237): the breakpoint and theme an edit is made at, as words. */
import { describe, expect, it } from "vitest";
import { chooseBreakpoint, type DeclaredBreakpoint } from "./breakpointScope.js";
import { breakpointName, plainSize, scopeChipLabel, scopeChipTitle } from "./scopeChipModel.js";

const token = (width: number, file = "src/tokens.css"): DeclaredBreakpoint => ({ width, query: "token", file });

describe("scopeChipLabel", () => {
  it("names the breakpoint and the forced theme", () => {
    expect(scopeChipLabel("below", { width: 768, name: "md" }, "dark")).toBe("md · dark");
    expect(scopeChipLabel("all", { width: 768, name: "md" }, null)).toBe("All sizes · all themes");
    expect(scopeChipLabel("all", null, null)).toBe("All sizes · all themes");
    expect(scopeChipLabel("below", { width: 768 }, "light")).toBe("≤ 768px · light");
    expect(scopeChipLabel("below", { width: 768, name: null }, null)).toBe("≤ 768px · all themes");
    expect(scopeChipLabel("all", { width: 390 }, "dark")).toBe("All sizes · dark");
  });

  it("is All sizes when there is no breakpoint to scope to (desktop-wide canvas)", () => {
    expect(scopeChipLabel("below", null, "dark")).toBe("All sizes · dark");
  });

  it("Simple: plain words, no px or media query", () => {
    expect(scopeChipLabel("below", { width: 390 }, "dark", { simple: true })).toBe("Phone size · dark");
    expect(scopeChipLabel("below", { width: 768, name: "md" }, null, { simple: true })).toBe("Tablet size · all themes");
    expect(scopeChipLabel("all", { width: 390 }, null, { simple: true })).toBe("All sizes · all themes");
    expect(plainSize(600)).toBe("Phone size");
    expect(plainSize(1024)).toBe("Tablet size");
    expect(plainSize(1440)).toBe("Desktop size");
  });
});

describe("scopeChipTitle", () => {
  it("spells out the @media rule and the theme", () => {
    expect(scopeChipTitle("below", { width: 768, name: "md" }, "dark")).toBe(
      "Changes go into @media (max-width: 768px), the app's md breakpoint, seen in the dark theme (tokens keep their value in each theme). Click to change it under Apply at.",
    );
    expect(scopeChipTitle("all", null, null)).toBe("Changes apply at every size, in every theme.");
  });

  it("Simple has no media query", () => {
    const t = scopeChipTitle("below", { width: 390 }, null, { simple: true });
    expect(t).toBe("Changes apply at this size (390px wide) and below, in every theme. Click to change it under Apply at.");
    expect(t).not.toContain("@media");
  });
});

describe("breakpointName", () => {
  const tokens = [
    { name: "--color-ink", value: "#000" },
    { name: "--breakpoint-sm", value: "480px" },
    { name: "--breakpoint-md", value: "48rem" },
    { name: "--screen-lg", value: "1024px" },
  ];

  it("reads the name off the breakpoint token with that width", () => {
    expect(breakpointName(chooseBreakpoint(390, [token(480), token(768)]), tokens)).toBe("sm");
    expect(breakpointName(chooseBreakpoint(600, [token(480), token(768)]), tokens)).toBe("md");
    expect(breakpointName(chooseBreakpoint(900, [{ width: 1024, query: "max-width", file: "src/a.css" }]), tokens)).toBe("lg");
  });

  it("a mobile-first min-width breakpoint keeps its name (max-width is one px under it)", () => {
    const bp = chooseBreakpoint(390, [{ width: 768, query: "min-width", file: "src/a.css" }]);
    expect(bp.width).toBe(767);
    expect(breakpointName(bp, tokens)).toBe("md");
  });

  it("is null for the canvas width, an unnamed width or a bare token", () => {
    expect(breakpointName(chooseBreakpoint(390, []), tokens)).toBeNull();
    expect(breakpointName(chooseBreakpoint(390, [token(640)]), tokens)).toBeNull();
    expect(breakpointName(chooseBreakpoint(390, [token(640)]), [{ name: "--breakpoint", value: "640px" }])).toBeNull();
    expect(breakpointName(null, tokens)).toBeNull();
  });
});
