import { describe, expect, it } from "vitest";
import { optionsFromPrompt } from "./variantsApi.js";
import {
  FIELDS,
  GROUPS,
  sameFamily,
  isHiddenValue,
  matchToken,
  opacityNumber,
  opacityPercent,
  stepOpacity,
  toggleChange,
  offSystem,
  optionsPrompt,
  stepToken,
  stepValue,
  valueParts,
  tokenChange,
  tokensFor,
  valueChange,
} from "./inspectorModel.js";
import type { Token } from "./tokens.js";

const T = (name: string, value: string): Token => ({ name, value, file: "src/tokens.css" });
const TOKENS: Token[] = [
  T("--color-accent", "#2b59ff"),
  T("--color-ink", "#0e0f12"),
  T("--space-2", "8px"),
  T("--space-1", "4px"),
  T("--space-3", "12px"),
  T("--space-4", "16px"),
  T("--radius-sm", "4px"),
  T("--radius-md", "8px"),
  T("--font-size-sm", "13px"),
  T("--font-size-md", "14px"),
  T("--font-weight-medium", "500"),
  T("--shadow-card", "0 1px 2px rgba(0,0,0,.06)"),
];
const field = (prop: string) => FIELDS.find((f) => f.prop === prop)!;

describe("tokensFor", () => {
  it("offers the right tokens per field, scales sorted small → large", () => {
    expect(tokensFor("spacing", TOKENS).map((t) => t.name)).toEqual(["--space-1", "--space-2", "--space-3", "--space-4"]);
    expect(tokensFor("radius", TOKENS).map((t) => t.name)).toEqual(["--radius-sm", "--radius-md"]);
    expect(tokensFor("color", TOKENS).map((t) => t.name)).toEqual(["--color-accent", "--color-ink"]);
    expect(tokensFor("font-size", TOKENS).map((t) => t.name)).toEqual(["--font-size-sm", "--font-size-md"]);
    expect(tokensFor("font-weight", TOKENS).map((t) => t.name)).toEqual(["--font-weight-medium"]);
    expect(tokensFor("shadow", TOKENS).map((t) => t.name)).toEqual(["--shadow-card"]);
    expect(tokensFor("enum", TOKENS)).toEqual([]);
  });
});

describe("matchToken", () => {
  it("names the token a computed value comes from", () => {
    expect(matchToken("spacing", "12px", TOKENS)?.name).toBe("--space-3");
    expect(matchToken("color", "rgb(43, 89, 255)", TOKENS)?.name).toBe("--color-accent");
    expect(matchToken("radius", "8px", TOKENS)?.name).toBe("--radius-md");
    expect(matchToken("spacing", "10px", TOKENS)).toBeUndefined();
    expect(matchToken("spacing", "8px 16px", TOKENS)).toBeUndefined();
  });
});

describe("stepToken", () => {
  it("steps through the scale from a token, an exact raw value, or between steps", () => {
    expect(stepToken("spacing", "var(--space-2)", TOKENS, 1)?.name).toBe("--space-3");
    expect(stepToken("spacing", "var(--space-2)", TOKENS, -1)?.name).toBe("--space-1");
    expect(stepToken("spacing", "12px", TOKENS, 1)?.name).toBe("--space-4");
    expect(stepToken("spacing", "10px", TOKENS, 1)?.name).toBe("--space-3");
    expect(stepToken("spacing", "10px", TOKENS, -1)?.name).toBe("--space-2");
    expect(stepToken("spacing", "var(--space-4)", TOKENS, 1)).toBeUndefined();
    expect(stepToken("spacing", "", TOKENS, 1)?.name).toBe("--space-1");
    expect(stepToken("radius", "8px", TOKENS, -1)?.name).toBe("--radius-sm");
  });
});

describe("stepValue (multi-value shorthands, QA on #216)", () => {
  const T2 = [...TOKENS, T("--space-5", "24px")];
  it("steps each part of a shorthand, keeping its shape", () => {
    expect(stepValue("spacing", "8px 16px", T2, 1)).toEqual({ value: "var(--space-3) var(--space-5)" });
    expect(stepValue("spacing", "8px 16px", T2, -1)).toEqual({ value: "var(--space-1) var(--space-3)" });
    expect(stepValue("spacing", "var(--space-3) var(--space-5)", T2, -1)).toEqual({ value: "var(--space-2) var(--space-4)" });
  });
  it("a part at the end of the scale stays; nothing to step → undefined", () => {
    expect(stepValue("spacing", "16px 24px", T2, 1)).toEqual({ value: "var(--space-5) 24px" });
    expect(stepValue("spacing", "24px 24px", T2, 1)).toBeUndefined();
  });
  it("a single value steps to a token, as before", () => {
    expect(stepValue("spacing", "8px", T2, 1)).toEqual({ value: "var(--space-3)", token: "--space-3" });
  });
  it("valueParts splits on top-level whitespace only", () => {
    expect(valueParts(" var(--a, 1px 2px)  16px ")).toEqual(["var(--a, 1px 2px)", "16px"]);
  });
});

describe("offSystem", () => {
  it("tokens, keywords and enum choices are on-system", () => {
    expect(offSystem(field("padding"), "var(--space-3)", TOKENS)).toBeNull();
    expect(offSystem(field("padding"), "0", TOKENS)).toBeNull();
    expect(offSystem(field("width"), "auto", TOKENS)).toBeNull();
    expect(offSystem(field("flex-direction"), "column", TOKENS)).toBeNull();
    expect(offSystem(field("padding"), "var(--space-2) var(--space-4)", TOKENS)).toBeNull();
    expect(offSystem(field("padding"), "0 var(--space-4)", TOKENS)).toBeNull();
    expect(offSystem(field("padding"), "var(--space-2) 15px", TOKENS)).not.toBeNull();
  });

  it("raw values are off-system, with the guardrail engine's suggestion (exact spacing, nearest colour)", () => {
    expect(offSystem(field("padding"), "12px", TOKENS)).toEqual({ suggestion: "--space-3" });
    expect(offSystem(field("color"), "#2a58fe", TOKENS)).toEqual({ suggestion: "--color-accent" });
  });

  it("falls back to the nearest step on the field's own scale", () => {
    expect(offSystem(field("padding"), "13px", TOKENS)).toEqual({ suggestion: "--space-3" });
    expect(offSystem(field("border-radius"), "7px", TOKENS)).toEqual({ suggestion: "--radius-md" });
    expect(offSystem(field("font-size"), "15px", TOKENS)).toEqual({ suggestion: "--font-size-md" });
    expect(offSystem(field("padding"), "var(--not-a-token)", TOKENS)).toEqual({});
  });
});

describe("changes", () => {
  it("tokenChange / valueChange record the token, and mark typed off-system values for the agent", () => {
    expect(tokenChange("padding", "--space-3")).toEqual({ prop: "padding", value: "var(--space-3)", token: "--space-3" });
    expect(valueChange(field("padding"), " var(--space-2) ", TOKENS)).toEqual({ prop: "padding", value: "var(--space-2)", token: "--space-2" });
    expect(valueChange(field("padding"), "10px", TOKENS)).toEqual({ prop: "padding", value: "10px", offSystem: true });
    expect(valueChange(field("width"), "auto", TOKENS)).toEqual({ prop: "width", value: "auto" });
  });

  it("optionsPrompt seeds a one-line '3 options' prompt", () => {
    const p = optionsPrompt([tokenChange("padding", "--space-3"), tokenChange("border-radius", "--radius-md")]);
    expect(p).toBe("Start from padding: var(--space-3), border-radius: var(--radius-md) and give me 3 options");
    expect(optionsFromPrompt(p)).toBe(3);
  });
});

describe("type styles (#341)", () => {
  const TYPE: Token[] = [
    T("--font-sans", '"Geist", ui-sans-serif, system-ui, sans-serif'),
    T("--font-mono", '"Geist Mono", ui-monospace, monospace'),
    T("--font-size-md", "14px"),
    T("--font-size-xl", "24px"),
    T("--text-lg", "18px"),
    T("--font-weight-regular", "400"),
    T("--font-weight-semibold", "600"),
    T("--leading-tight", "1.25"),
    T("--leading-normal", "1.5"),
    T("--tracking-wide", "0.05em"),
    T("--tracking-tight", "-0.5px"),
    T("--color-ink", "#0e0f12"),
  ];
  const field = (prop: string) => FIELDS.find((f) => f.prop === prop)!;

  it("has a Type section with family, weight, size, line height, letter spacing and text colour", () => {
    expect(GROUPS).toContain("Type");
    expect(FIELDS.filter((f) => f.group === "Type").map((f) => f.prop)).toEqual([
      "font-family",
      "font-weight",
      "font-size",
      "line-height",
      "letter-spacing",
      "text-align",
      "color",
    ]);
  });

  it("offers --font-* family tokens, not --font-size / --font-weight", () => {
    expect(tokensFor("font-family", TYPE).map((t) => t.name)).toEqual(["--font-sans", "--font-mono"]);
    expect(tokensFor("font-size", TYPE).map((t) => t.name)).toEqual(["--font-size-md", "--text-lg", "--font-size-xl"]);
    expect(tokensFor("letter-spacing", TYPE).map((t) => t.name)).toEqual(["--tracking-tight", "--tracking-wide"]);
    expect(tokensFor("color", TYPE).map((t) => t.name)).toEqual(["--color-ink"]);
  });

  it("matches a computed family ignoring quotes, case and spaces", () => {
    expect(sameFamily('"Geist", ui-sans-serif', "geist,ui-sans-serif")).toBe(true);
    expect(sameFamily("Geist", "Geist Mono")).toBe(false);
    expect(matchToken("font-family", "Geist, ui-sans-serif, system-ui, sans-serif", TYPE)?.name).toBe("--font-sans");
    expect(matchToken("font-family", "Georgia, serif", TYPE)).toBeUndefined();
  });

  it("matches size and weight tokens from computed values", () => {
    expect(matchToken("font-size", "24px", TYPE)?.name).toBe("--font-size-xl");
    expect(matchToken("font-weight", "600", TYPE)?.name).toBe("--font-weight-semibold");
    expect(matchToken("font-weight", "700", TYPE)).toBeUndefined();
  });

  it("matches unitless line height and em letter spacing via the computed font size", () => {
    expect(matchToken("line-height", "21px", TYPE, { fontSize: "14px" })?.name).toBe("--leading-normal");
    expect(matchToken("line-height", "30px", TYPE, { fontSize: "24px" })?.name).toBe("--leading-tight");
    expect(matchToken("line-height", "21px", TYPE)).toBeUndefined();
    expect(matchToken("letter-spacing", "0.7px", TYPE, { fontSize: "14px" })?.name).toBe("--tracking-wide");
    expect(matchToken("letter-spacing", "-0.5px", TYPE)?.name).toBe("--tracking-tight");
  });

  it("steps weight and letter spacing along their scales", () => {
    expect(stepToken("font-weight", "400", TYPE, 1)?.name).toBe("--font-weight-semibold");
    expect(stepToken("letter-spacing", "var(--tracking-tight)", TYPE, 1)?.name).toBe("--tracking-wide");
  });

  it("flags off-system type values: a raw family, size or custom text colour", () => {
    expect(offSystem(field("font-family"), "Comic Sans MS", TYPE)).not.toBeNull();
    expect(offSystem(field("font-family"), "var(--font-sans)", TYPE)).toBeNull();
    expect(offSystem(field("font-size"), "23px", TYPE)?.suggestion).toBe("--font-size-xl");
    expect(valueChange(field("color"), "#ff00aa", TYPE)).toMatchObject({ offSystem: true });
    expect(valueChange(field("letter-spacing"), "var(--tracking-wide)", TYPE)).toEqual({
      prop: "letter-spacing",
      value: "var(--tracking-wide)",
      token: "--tracking-wide",
    });
  });
});

describe("appearance fields (#404): text align, opacity, overflow, Hide", () => {
  const OPACITY: Token[] = [T("--opacity-50", "0.5"), T("--opacity-full", "100%"), T("--opacity-muted", "0.7"), T("--opacity-0", "0"), T("--space-2", "8px")];

  it("adds Align to Type, Opacity to Fill & border, Overflow and Hide to Layout", () => {
    expect(field("text-align")).toMatchObject({ kind: "enum", group: "Type", segmented: true, options: ["left", "center", "right", "justify"] });
    expect(field("opacity")).toMatchObject({ kind: "opacity", group: "Fill & border" });
    expect(field("overflow")).toMatchObject({ kind: "enum", group: "Layout", options: ["visible", "hidden", "auto", "scroll"] });
    expect(field("display")).toMatchObject({ kind: "toggle", label: "Hide", group: "Layout", on: "none" });
    expect(field("overflow").flexOnly).toBeUndefined();
  });

  it("reads opacity as 0-1 from a number or a percentage", () => {
    expect(opacityNumber("0.5")).toBe(0.5);
    expect(opacityNumber("40%")).toBe(0.4);
    expect(opacityNumber(".25")).toBe(0.25);
    expect(Number.isNaN(opacityNumber("var(--x)"))).toBe(true);
    expect(opacityPercent("0.45")).toBe("45%");
    expect(opacityPercent("var(--opacity-50)")).toBe("var(--opacity-50)");
  });

  it("offers --opacity-* tokens sorted low → high, and matches computed values to them", () => {
    expect(tokensFor("opacity", OPACITY).map((t) => t.name)).toEqual(["--opacity-0", "--opacity-50", "--opacity-muted", "--opacity-full"]);
    expect(matchToken("opacity", "0.5", OPACITY)?.name).toBe("--opacity-50");
    expect(matchToken("opacity", "1", OPACITY)?.name).toBe("--opacity-full");
    expect(matchToken("opacity", "0.6", OPACITY)).toBeUndefined();
  });

  it("steps opacity through its tokens when the repo has some", () => {
    expect(stepValue("opacity", "1", OPACITY, -1)).toEqual({ value: "var(--opacity-muted)", token: "--opacity-muted" });
    expect(stepValue("opacity", "var(--opacity-muted)", OPACITY, -1)).toEqual({ value: "var(--opacity-50)", token: "--opacity-50" });
    expect(stepValue("opacity", "0.6", OPACITY, 1)?.token).toBe("--opacity-muted");
    expect(stepValue("opacity", "var(--opacity-full)", OPACITY, 1)).toBeUndefined();
  });

  it("without opacity tokens, steps 0-100% by 5% and marks the raw value off-system", () => {
    expect(stepValue("opacity", "1", TOKENS, -1)).toEqual({ value: "0.95" });
    expect(stepOpacity("0.95", -1)).toEqual({ value: "0.9" });
    expect(stepOpacity("0.42", 1)).toEqual({ value: "0.45" });
    expect(stepOpacity("0.42", -1)).toEqual({ value: "0.4" });
    expect(stepOpacity("1", 1)).toBeUndefined();
    expect(stepOpacity("0", -1)).toBeUndefined();
    expect(valueChange(field("opacity"), "0.95", TOKENS)).toEqual({ prop: "opacity", value: "0.95", offSystem: true });
    expect(offSystem(field("opacity"), "1", TOKENS)).toBeNull();
    expect(offSystem(field("opacity"), "0.6", OPACITY)?.suggestion).toBe("--opacity-50");
    expect(valueChange(field("opacity"), "var(--opacity-50)", OPACITY)).toEqual({ prop: "opacity", value: "var(--opacity-50)", token: "--opacity-50" });
  });

  it("never marks text-align, overflow or Hide off-system", () => {
    expect(valueChange(field("text-align"), "center", TOKENS)).toEqual({ prop: "text-align", value: "center" });
    expect(valueChange(field("overflow"), "hidden", TOKENS)).toEqual({ prop: "overflow", value: "hidden" });
    expect(offSystem(field("display"), "none", TOKENS)).toBeNull();
  });

  it("Hide writes display: none, and showing a hidden element again writes display: revert", () => {
    const hide = field("display");
    expect(toggleChange(hide, "flex", true)).toEqual({ prop: "display", value: "none" });
    expect(toggleChange(hide, "none", true)).toBeNull();
    expect(toggleChange(hide, "none", false)).toEqual({ prop: "display", value: "revert" });
    expect(toggleChange(hide, "block", false)).toBeNull();
    expect(isHiddenValue("block")).toBe(false);
    expect(isHiddenValue("block", { value: "none" })).toBe(true);
    expect(isHiddenValue("none", { value: "revert" })).toBe(false);
  });
});
