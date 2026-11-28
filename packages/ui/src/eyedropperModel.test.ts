import { describe, expect, it } from "vitest";
import { defaultRole, deltaE, matchColor, matchLabel, matchSample, pickChange, toHex } from "./eyedropperModel.js";
import type { Token } from "./tokens.js";

const tok = (name: string, value: string): Token => ({ name, value, file: "src/tokens.css" });
const TOKENS: Token[] = [
  tok("--color-success-bg", "#e3f6ec"),
  tok("--color-ink", "#0e0f12"),
  tok("--color-accent", "#2b59ff"),
  tok("--color-scrim", "rgba(14, 15, 18, 0.5)"),
  tok("--space-2", "8px"),
];

describe("eyedropper colour → token (#382)", () => {
  it("an exact match is the token", () => {
    expect(matchColor("rgb(227, 246, 236)", TOKENS)).toMatchObject({ kind: "token", token: "--color-success-bg", hex: "#e3f6ec", deltaE: 0 });
    expect(matchColor("#2B59FF", TOKENS)).toMatchObject({ kind: "token", token: "--color-accent" });
  });

  it("an off-token colour names the nearest token by ΔE", () => {
    const m = matchColor("rgb(40, 90, 250)", TOKENS);
    expect(m.kind).toBe("nearest");
    expect(m.token).toBe("--color-accent");
    expect(m.deltaE).toBeGreaterThan(0);
    expect(m.deltaE).toBeLessThan(5);
    expect(matchLabel(m)).toBe(`nearest: --color-accent (ΔE ${m.deltaE})`);
    // Near-black goes to ink, not to the accent.
    expect(matchColor("rgb(20, 20, 20)", TOKENS).token).toBe("--color-ink");
  });

  it("ΔE is perceptual: zero for the same colour, ~100 for black vs white", () => {
    expect(deltaE([10, 20, 30, 1], [10, 20, 30, 1])).toBe(0);
    expect(deltaE([0, 0, 0, 1], [255, 255, 255, 1])).toBeCloseTo(100, 0);
  });

  it("alpha must match for a token; otherwise it counts towards ΔE", () => {
    expect(matchColor("rgba(14, 15, 18, 0.5)", TOKENS)).toMatchObject({ kind: "token", token: "--color-scrim" });
    // The same RGB as --color-ink but half transparent is the scrim, not ink.
    const half = matchColor("rgba(14, 15, 18, 0.45)", TOKENS);
    expect(half).toMatchObject({ kind: "nearest", token: "--color-scrim" });
    expect(half.hex).toBe("#0e0f1273");
    // Opaque ink is ink, not the scrim.
    expect(matchColor("rgb(14, 15, 18)", TOKENS)).toMatchObject({ kind: "token", token: "--color-ink" });
  });

  it("transparent is transparent (or a transparent token when the repo has one)", () => {
    expect(matchColor("rgba(0, 0, 0, 0)", TOKENS)).toMatchObject({ kind: "transparent" });
    expect(matchColor("transparent", TOKENS)).toMatchObject({ kind: "transparent" });
    expect(matchLabel(matchColor("transparent", TOKENS))).toBe("transparent");
    expect(matchColor("rgba(0, 0, 0, 0)", [...TOKENS, tok("--color-none", "transparent")])).toMatchObject({ kind: "token", token: "--color-none" });
  });

  it("no colour tokens, or not a colour", () => {
    expect(matchColor("rgb(1, 2, 3)", [])).toMatchObject({ kind: "none", hex: "#010203" });
    expect(matchLabel(matchColor("rgb(1, 2, 3)", []))).toBe("off-system");
    expect(matchColor("currentcolor", TOKENS)).toMatchObject({ kind: "none", hex: "" });
  });

  it("toHex keeps alpha only when it isn't opaque", () => {
    expect(toHex([255, 0, 16, 1])).toBe("#ff0010");
    expect(toHex([255, 0, 16, 0.5])).toBe("#ff001080");
  });
});

describe("eyedropper pick → pending change (#382)", () => {
  const sample = { src: "a:1:1", component: "StatusPill", tag: "span", label: "<StatusPill> a:1", text: "rgb(14, 15, 18)", background: "rgb(227, 246, 236)", border: "" };

  it("matches every colour the sample has, leaving out a missing border", () => {
    const m = matchSample(sample, TOKENS);
    expect(m.text?.token).toBe("--color-ink");
    expect(m.background?.token).toBe("--color-success-bg");
    expect(m.border).toBeUndefined();
    expect(defaultRole(m)).toBe("background");
    expect(defaultRole(matchSample({ ...sample, background: "rgba(0, 0, 0, 0)" }, TOKENS))).toBe("text");
  });

  it("a token pick sets the token on the chosen property", () => {
    const m = matchColor("rgb(227, 246, 236)", TOKENS);
    expect(pickChange(m, "background")).toEqual({ prop: "background-color", value: "var(--color-success-bg)", token: "--color-success-bg" });
    expect(pickChange(m, "text")).toMatchObject({ prop: "color", token: "--color-success-bg" });
    expect(pickChange(m, "border")).toMatchObject({ prop: "border-color", token: "--color-success-bg" });
    // "raw" does nothing for an on-token colour: it is the token.
    expect(pickChange(m, "background", true)).toMatchObject({ token: "--color-success-bg" });
  });

  it("off-token: nearest token by default, or the raw value marked off-system", () => {
    const m = matchColor("rgb(40, 90, 250)", TOKENS);
    expect(pickChange(m, "background")).toEqual({ prop: "background-color", value: "var(--color-accent)", token: "--color-accent" });
    expect(pickChange(m, "background", true)).toEqual({ prop: "background-color", value: "#285afa", offSystem: true });
  });

  it("transparent sets transparent; nothing to set for a non-colour", () => {
    expect(pickChange(matchColor("transparent", TOKENS), "background")).toEqual({ prop: "background-color", value: "transparent" });
    expect(pickChange(matchColor("currentcolor", TOKENS), "text")).toBeNull();
  });
});
