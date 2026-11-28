import { describe, expect, it } from "vitest";
import type { Token } from "./tokens.js";
import { FONT_SIZE_CAP_PX, lengthToPx, previewKind, resolveTokenValue, SPACING_CAP_PX, tokenPreview } from "./tokenPreviewModel.js";

const tk = (name: string, value: string): Token => ({ name, value, file: "src/tokens.css" });

describe("previewKind", () => {
  const kind = (name: string, value: string) => previewKind({ name, value }, value);
  it("maps each token kind to its preview", () => {
    expect(kind("--color-accent", "#2b59ff")).toBe("none");
    expect(kind("--space-2", "8px")).toBe("spacing");
    expect(kind("--ip-control-sm", "24px")).toBe("spacing");
    expect(kind("--radius-md", "8px")).toBe("radius");
    expect(kind("--ip-fs-xs", "11px")).toBe("font-size");
    expect(kind("--font-size-lg", "1.25rem")).toBe("font-size");
    expect(kind("--font-weight-bold", "700")).toBe("font-weight");
    expect(kind("--ip-font", '"Geist Variable", "Geist", ui-sans-serif, sans-serif')).toBe("font-family");
    expect(kind("--font-sans", "Geist, sans-serif")).toBe("font-family");
    expect(kind("--ip-mono", "ui-monospace, Menlo, monospace")).toBe("font-family");
    expect(kind("--ip-shadow-md", "0 8px 24px rgba(14, 15, 18, 0.12)")).toBe("shadow");
    expect(kind("--ip-focus-ring", "0 0 0 2px var(--ip-bg), 0 0 0 4px var(--ip-accent)")).toBe("shadow");
    expect(kind("--elevation-1", "inset 0 1px 0 #000")).toBe("shadow");
    expect(kind("--dur-fast", "140ms")).toBe("text");
    expect(kind("--ease-standard", "cubic-bezier(0.2, 0, 0, 1)")).toBe("text");
    expect(kind("--z-modal", "100")).toBe("text");
  });
  it("is text when the value can't be resolved", () => {
    expect(previewKind({ name: "--space-x", value: "var(--nope)" }, null)).toBe("text");
  });
});

describe("resolveTokenValue", () => {
  const tokens = [tk("--a", "var(--b)"), tk("--b", "var(--c)"), tk("--c", "12px"), tk("--x", "var(--y)"), tk("--y", "var(--x)"), tk("--self", "var(--self)")];
  it("follows var() chains through the token list", () => {
    expect(resolveTokenValue("var(--a)", tokens)).toBe("12px");
    expect(resolveTokenValue(" 4px ", tokens)).toBe("4px");
  });
  it("uses the fallback for unknown names", () => {
    expect(resolveTokenValue("var(--missing, var(--c))", tokens)).toBe("12px");
    expect(resolveTokenValue("var(--missing, 2rem)", tokens)).toBe("2rem");
    expect(resolveTokenValue("var(--missing)", tokens)).toBeNull();
  });
  it("is cycle-safe", () => {
    expect(resolveTokenValue("var(--x)", tokens)).toBeNull();
    expect(resolveTokenValue("var(--self)", tokens)).toBeNull();
  });
});

describe("tokenPreview", () => {
  it("draws spacing bars at their px width, capped", () => {
    expect(tokenPreview(tk("--space-2", "8px"), [])).toEqual({ kind: "spacing", value: "8px", px: 8, width: 8, capped: false });
    expect(tokenPreview(tk("--space-lg", "1.5rem"), [])).toMatchObject({ px: 24, width: 24, capped: false });
    expect(tokenPreview(tk("--space-huge", "200px"), [])).toMatchObject({ px: 200, width: SPACING_CAP_PX, capped: true });
  });
  it("caps big font sizes", () => {
    expect(tokenPreview(tk("--fs-sm", "12px"), [])).toEqual({ kind: "font-size", value: "12px", size: "12px", capped: false });
    expect(tokenPreview(tk("--fs-display", "4rem"), [])).toMatchObject({ size: `${FONT_SIZE_CAP_PX}px`, capped: true });
  });
  it("resolves var() before choosing the preview", () => {
    const tokens = [tk("--space-4", "16px"), tk("--gap", "var(--space-4)"), tk("--blue", "#00f"), tk("--link", "var(--blue)")];
    expect(tokenPreview(tokens[1]!, tokens)).toMatchObject({ kind: "spacing", value: "16px", px: 16 });
    expect(tokenPreview(tokens[3]!, tokens)).toEqual({ kind: "color", value: "#00f" });
  });
  it("keeps colours to the panel's swatch and durations as text", () => {
    expect(tokenPreview(tk("--blue", "#00f"), [])).toEqual({ kind: "none" });
    expect(tokenPreview(tk("--dur-base", "220ms"), [])).toEqual({ kind: "text", value: "220ms" });
  });
});

describe("lengthToPx", () => {
  it("converts px, rem and em", () => {
    expect(lengthToPx("10px")).toBe(10);
    expect(lengthToPx("0.5rem")).toBe(8);
    expect(lengthToPx("0")).toBe(0);
    expect(lengthToPx("50%")).toBeNull();
  });
});
