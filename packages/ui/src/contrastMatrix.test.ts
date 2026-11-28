import { describe, expect, it } from "vitest";
import { colorTokens, contrastMatrix, filterMatrix, grade, pagePairs, pairKey, resolveValue } from "./contrastMatrix.js";
import { themedTokens, type Token } from "./tokens.js";

const tok = (name: string, value: string): Token => ({ name, value, file: "src/tokens.css" });

describe("contrastMatrix (#506)", () => {
  it("computes known WCAG ratios and grades AA / AA large / AAA", () => {
    const m = contrastMatrix([tok("--black", "#000"), tok("--white", "#ffffff"), tok("--grey", "#767676"), tok("--light", "#777777")]);
    const cell = (fg: string, bg: string) => m.cells.flat().find((c) => c.fg === fg && c.bg === bg)!;
    expect(cell("--black", "--white")).toMatchObject({ ratio: 21, aa: true, aaLarge: true, aaa: true });
    expect(cell("--white", "--black").ratio).toBe(21);
    // #767676 on white is the classic 4.54:1 (passes AA, fails AAA); #777777 is 4.48:1 (fails AA).
    expect(cell("--grey", "--white")).toMatchObject({ ratio: 4.54, aa: true, aaLarge: true, aaa: false });
    expect(cell("--light", "--white")).toMatchObject({ ratio: 4.48, aa: false, aaLarge: true, aaa: false });
    expect(cell("--white", "--white")).toMatchObject({ ratio: 1, aa: false, aaLarge: false });
    expect(m.cells).toHaveLength(4);
    expect(m.cells[0]).toHaveLength(4);
  });

  it("grades on the rounded ratio, with the thresholds 4.5 / 3 / 7", () => {
    expect(grade(4.496)).toMatchObject({ ratio: 4.5, aa: true });
    expect(grade(2.99)).toMatchObject({ aa: false, aaLarge: false });
    expect(grade(3)).toMatchObject({ aa: false, aaLarge: true });
    expect(grade(7)).toMatchObject({ aaa: true });
  });

  it("resolves var() aliases, chains and fallbacks", () => {
    const by = new Map([
      ["--ink", "#0e0f12"],
      ["--text", "var(--ink)"],
      ["--body", "var(--text)"],
    ]);
    expect(resolveValue("var(--body)", by)).toEqual({ ok: true, value: "#0e0f12", alias: true });
    expect(resolveValue("var(--missing, #fff)", by)).toEqual({ ok: true, value: "#fff", alias: true });
    expect(resolveValue("#123", by)).toEqual({ ok: true, value: "#123", alias: false });
    const { colors } = colorTokens([tok("--ink", "#0e0f12"), tok("--text", "var(--ink)"), tok("--surface", "#fff")]);
    expect(colors.map((c) => c.name)).toEqual(["--ink", "--text", "--surface"]);
    expect(colors[1]).toMatchObject({ value: "var(--ink)", resolved: "#0e0f12", alias: true, rgb: [14, 15, 18] });
  });

  it("lists unresolvable colour values separately instead of guessing; ignores non-colour tokens", () => {
    const { colors, unresolvable } = colorTokens([
      tok("--a", "#fff"),
      tok("--broken", "var(--nope)"),
      tok("--loop-a", "var(--loop-b)"),
      tok("--loop-b", "var(--loop-a)"),
      tok("--brand", "oklch(60% 0.2 260)"),
      tok("--mix", "color-mix(in srgb, red, blue)"),
      tok("--space-1", "4px"),
      tok("--font-sans", "Geist, sans-serif"),
      tok("--gap", "var(--unknown)"),
    ]);
    expect(colors.map((c) => c.name)).toEqual(["--a"]);
    expect(unresolvable.map((u) => u.name)).toEqual(["--broken", "--loop-a", "--loop-b", "--brand", "--mix"]);
    expect(unresolvable[0]!.reason).toMatch(/--nope is not a token/);
    expect(unresolvable[1]!.reason).toMatch(/circular/);
    expect(unresolvable[3]!.reason).toMatch(/can't compute/);
  });

  it("composites translucent tokens (text over the background, background over white)", () => {
    const m = contrastMatrix([tok("--black", "#000000"), tok("--half", "rgba(0, 0, 0, 0.5)"), tok("--white", "#fff")]);
    const half = m.cells[1]!.find((c) => c.bg === "--white")!;
    // 50% black over white is #808080: 3.95:1.
    expect(half.ratio).toBe(3.95);
    const onHalf = m.cells[2]!.find((c) => c.bg === "--half")!;
    expect(onHalf.ratio).toBe(3.95);
  });

  it("recomputes for a theme's token values (themedTokens)", () => {
    const tokens = [tok("--color-ink", "#0e0f12"), tok("--color-surface", "#ffffff"), tok("--color-border", "#e3e5ea")];
    const light = contrastMatrix(tokens);
    const dark = contrastMatrix(themedTokens(tokens, { "--color-ink": "#eceef2", "--color-surface": "#17191e" }));
    const inkOnSurface = (m: ReturnType<typeof contrastMatrix>) => m.cells[0]!.find((c) => c.bg === "--color-surface")!;
    expect(inkOnSurface(light).ratio).toBeGreaterThan(18);
    expect(inkOnSurface(dark).ratio).toBeGreaterThan(14);
    expect(inkOnSurface(dark).ratio).not.toBe(inkOnSurface(light).ratio);
    // The border is light grey: on the dark surface it passes, on white it fails.
    const borderOnSurface = (m: ReturnType<typeof contrastMatrix>) => m.cells[2]!.find((c) => c.bg === "--color-surface")!;
    expect(borderOnSurface(light).aa).toBe(false);
    expect(borderOnSurface(dark).aa).toBe(true);
  });

  it("filters to failing pairs and to pairs used on the page, dropping empty rows/columns", () => {
    const m = contrastMatrix([tok("--ink", "#000"), tok("--muted", "#999"), tok("--surface", "#fff")]);
    const all = filterMatrix(m, {});
    expect(all.rows).toHaveLength(3);
    expect(all.shown).toBe(6); // diagonal not counted
    const failing = filterMatrix(m, { onlyFailing: true });
    expect(failing.visible("--muted", "--surface")).toBe(true);
    expect(failing.visible("--ink", "--surface")).toBe(false);
    expect(failing.failing).toBe(failing.shown);
    const used = filterMatrix(m, { used: new Set([pairKey("--ink", "--surface")]) });
    expect(used.rows.map((c) => c.name)).toEqual(["--ink"]);
    expect(used.cols.map((c) => c.name)).toEqual(["--surface"]);
    expect(used.shown).toBe(1);
    expect(filterMatrix(m, { onlyFailing: true, used: new Set([pairKey("--ink", "--surface")]) }).shown).toBe(0);
  });

  it("derives the page's pairs from the audit's text colour and painted background", () => {
    const { colors } = colorTokens([tok("--ink", "#0e0f12"), tok("--surface", "#ffffff"), tok("--accent", "#2b59ff"), tok("--on-accent", "#fff")]);
    const pairs = pagePairs(
      [
        { color: "rgb(14, 15, 18)", backgrounds: ["rgba(0, 0, 0, 0)", "rgb(255, 255, 255)"] },
        { color: "rgb(255, 255, 255)", backgrounds: ["rgb(43, 89, 255)"] },
        { color: "rgb(1, 2, 3)", backgrounds: [] },
      ],
      colors,
    );
    // White is both --surface and --on-accent: a value two tokens share gives both pairs.
    expect([...pairs].sort()).toEqual(["--ink|--on-accent", "--ink|--surface", "--on-accent|--accent", "--surface|--accent"].sort());
  });
});
