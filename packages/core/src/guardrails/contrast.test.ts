import { describe, expect, it } from "vitest";
import {
  checkContrast,
  composite,
  contrastRatio,
  contrastRegression,
  effectiveBackground,
  formatRatio,
  isLargeText,
  parseRgba,
  passingTokens,
  regressionText,
  relativeLuminance,
  toHex,
  tokensForColor,
} from "./contrast.js";

// The Invoices demo's colour tokens.
const TOKENS = [
  { name: "--color-accent", value: "#2b59ff" },
  { name: "--color-accent-hover", value: "#1f47e0" },
  { name: "--color-accent-contrast", value: "#ffffff" },
  { name: "--color-ink", value: "#0e0f12" },
  { name: "--color-ink-muted", value: "#5b6070" },
  { name: "--color-surface", value: "#ffffff" },
  { name: "--color-surface-muted", value: "#f4f5f7" },
  { name: "--color-border", value: "#e3e5ea" },
  { name: "--space-2", value: "8px" },
  { name: "--shadow-card", value: "0 1px 2px rgba(14, 15, 18, 0.06)" },
];

describe("parseRgba", () => {
  it("reads hex, rgb(a) in both syntaxes, hsl(a), transparent", () => {
    expect(parseRgba("#fff")).toEqual([255, 255, 255, 1]);
    expect(parseRgba("#2b59ff")).toEqual([43, 89, 255, 1]);
    expect(parseRgba("#00000080")).toEqual([0, 0, 0, 128 / 255]);
    expect(parseRgba("rgb(43, 89, 255)")).toEqual([43, 89, 255, 1]);
    expect(parseRgba("rgba(0, 0, 0, 0.5)")).toEqual([0, 0, 0, 0.5]);
    expect(parseRgba("rgb(0 0 0 / 25%)")).toEqual([0, 0, 0, 0.25]);
    expect(parseRgba("hsl(0, 100%, 50%)")).toEqual([255, 0, 0, 1]);
    expect(parseRgba("transparent")).toEqual([0, 0, 0, 0]);
    expect(parseRgba("var(--color-ink)")).toBeUndefined();
    expect(parseRgba("oklch(0.5 0.1 200)")).toBeUndefined();
  });
});

describe("contrast ratio", () => {
  it("matches the WCAG reference values", () => {
    expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
    expect(contrastRatio([255, 255, 255], [255, 255, 255])).toBe(1);
    // #767676 on white is the classic 4.54:1 AA pass.
    expect(contrastRatio([0x76, 0x76, 0x76], [255, 255, 255])).toBeCloseTo(4.54, 2);
    expect(relativeLuminance([255, 255, 255])).toBe(1);
  });

  it("formats ratios", () => {
    expect(formatRatio(4.5)).toBe("4.5:1");
    expect(formatRatio(21)).toBe("21:1");
    expect(formatRatio(1.234)).toBe("1.23:1");
  });
});

describe("large text", () => {
  it("is 24px+, or 18.66px+ and bold", () => {
    expect(isLargeText("24px", "400")).toBe(true);
    expect(isLargeText("19px", "700")).toBe(true);
    expect(isLargeText("19px", "600")).toBe(false);
    expect(isLargeText("14px", "bold")).toBe(false);
    expect(isLargeText(undefined, undefined)).toBe(false);
  });
});

describe("alpha backgrounds resolve against the parent", () => {
  it("composites from the first opaque ancestor down to the element", () => {
    // 50% black over white = mid grey; a transparent element shows its parent.
    expect(toHex(effectiveBackground(["rgba(0, 0, 0, 0.5)", "rgb(255, 255, 255)"]))).toBe("#808080");
    expect(toHex(effectiveBackground(["rgba(0, 0, 0, 0)", "rgb(43, 89, 255)", "rgb(0, 0, 0)"]))).toBe("#2b59ff");
    // Two translucent layers over a dark page.
    expect(toHex(effectiveBackground(["rgba(255, 255, 255, 0.5)", "rgba(0, 0, 0, 0.5)", "rgb(0, 0, 0)"]))).toBe("#808080");
    // Nothing opaque: the white canvas.
    expect(toHex(effectiveBackground(["rgba(0, 0, 0, 0)"]))).toBe("#ffffff");
    expect(toHex(effectiveBackground([]))).toBe("#ffffff");
  });

  it("composites translucent text over the background", () => {
    expect(toHex(composite([0, 0, 0, 0.5], [255, 255, 255]))).toBe("#808080");
    const r = checkContrast({ color: "rgba(0, 0, 0, 0.5)", backgrounds: ["rgba(0, 0, 0, 0)", "#ffffff"] })!;
    expect(r.foreground).toBe("#808080");
    expect(r.ratio).toBeCloseTo(3.95, 1);
    expect(r.aa).toBe(false);
  });
});

describe("checkContrast", () => {
  it("passes white text on the primary button at AA but not AAA", () => {
    const r = checkContrast({ color: "rgb(255, 255, 255)", backgrounds: ["rgb(43, 89, 255)"], fontSize: "14px", fontWeight: "500" })!;
    expect(r.background).toBe("#2b59ff");
    expect(r.ratio).toBeGreaterThan(4.5);
    expect(r.aa).toBe(true);
    expect(r.aaa).toBe(false);
    expect(r.largeText).toEqual({ aa: true, aaa: true });
  });

  it("uses the large-text thresholds for large text", () => {
    // ~3.95:1 fails AA for normal text but passes for large text.
    const input = { color: "#808080", backgrounds: ["#fff"] };
    expect(checkContrast({ ...input, fontSize: "14px" })!.aa).toBe(false);
    expect(checkContrast({ ...input, fontSize: "32px" })!.aa).toBe(true);
  });

  it("is undefined when the text colour can't be read", () => {
    expect(checkContrast({ color: "var(--x)", backgrounds: [] })).toBeUndefined();
  });
});

describe("tokensForColor", () => {
  it("names the tokens a computed colour is", () => {
    expect(tokensForColor("rgb(43, 89, 255)", TOKENS)).toEqual(["--color-accent"]);
    expect(tokensForColor("rgb(255, 255, 255)", TOKENS)).toEqual(["--color-accent-contrast", "--color-surface"]);
    expect(tokensForColor("rgb(1, 2, 3)", TOKENS)).toEqual([]);
  });
});

describe("passingTokens", () => {
  it("suggests the nearest text colours that pass, nearest first", () => {
    // Accent text on the accent button: 1:1.
    const input = { color: "rgb(43, 89, 255)", backgrounds: ["rgb(43, 89, 255)"], fontSize: "14px" };
    const s = passingTokens({ change: "color", input, tokens: TOKENS });
    expect(s.length).toBeGreaterThan(0);
    expect(s.length).toBeLessThanOrEqual(3);
    for (const x of s) expect(x.ratio).toBeGreaterThanOrEqual(4.5);
    const names = s.map((x) => x.token);
    expect(names).not.toContain("--color-accent");
    expect(names).not.toContain("--color-accent-hover");
    expect(names.some((n) => n === "--color-accent-contrast" || n === "--color-surface" || n === "--color-ink")).toBe(true);
  });

  it("suggests backgrounds that pass behind the current text", () => {
    const input = { color: "rgb(91, 96, 112)", backgrounds: ["rgb(14, 15, 18)"], fontSize: "14px" };
    const s = passingTokens({ change: "background-color", input, tokens: TOKENS, limit: 10 });
    expect(s.map((x) => x.token)).toContain("--color-surface");
    expect(s.map((x) => x.token)).not.toContain("--color-ink");
  });

  it("can aim for AAA", () => {
    const input = { color: "#5b6070", backgrounds: ["#ffffff"] };
    for (const x of passingTokens({ change: "color", input, tokens: TOKENS, level: "AAA", limit: 10 })) {
      expect(x.ratio).toBeGreaterThanOrEqual(7);
    }
  });
});

describe("contrastRegression", () => {
  const white = { color: "rgb(255, 255, 255)", backgrounds: ["rgb(43, 89, 255)"], fontSize: "14px" };

  it("flags an edit that makes the element fail AA", () => {
    const r = contrastRegression(white, { ...white, color: "rgb(31, 71, 224)" })!;
    expect(r.fails).toBe("AA");
    expect(r.after).toBeLessThan(r.before);
    expect(regressionText(r)).toMatch(/^Contrast dropped .*:1 → .*:1 — now fails WCAG AA \(normal text\)$/);
  });

  it("flags losing AAA, not a drop that stays above both lines", () => {
    const ink = { color: "#0e0f12", backgrounds: ["#ffffff"] };
    expect(contrastRegression(ink, { ...ink, color: "#5b6070" })?.fails).toBe("AAA");
    expect(contrastRegression(ink, { ...ink, color: "#16171b" })).toBeNull();
  });

  it("ignores improvements and unreadable colours", () => {
    expect(contrastRegression({ ...white, color: "#1f47e0" }, white)).toBeNull();
    expect(contrastRegression(white, { ...white, color: "var(--x)" })).toBeNull();
  });
});
