import { afterEach, describe, expect, it } from "vitest";
import { directNeedsAgent, findToken, parseDirect, planDirect, type DirectContext, type DirectRequest } from "./directWrite.js";
import { registerTokenFallbacks, type Token } from "./tokens.js";

afterEach(() => registerTokenFallbacks([]));

const up = (prop: string): DirectRequest => ({ kind: "step", prop, dir: 1 }) as DirectRequest;
const down = (prop: string): DirectRequest => ({ kind: "step", prop, dir: -1 }) as DirectRequest;
const token = (name: string, prop: string | null = null): DirectRequest => ({ kind: "token", prop, name }) as DirectRequest;

/** What the words mean (null: not a plain request, the agent gets it). */
const PHRASES: Array<[string, DirectRequest | null]> = [
  // Size
  ["bigger", up("size")],
  ["Bigger", up("size")],
  ["larger", up("size")],
  ["smaller", down("size")],
  ["a bit bigger", up("size")],
  ["make it a bit bigger", up("size")],
  ["slightly smaller", down("size")],
  ["bigger, please.", up("size")],
  ["bigger text", up("font-size")],
  ["text smaller", down("font-size")],
  ["larger font", up("font-size")],
  ["increase the font size", up("font-size")],
  ["reduce font-size", down("font-size")],
  // Spacing
  ["more padding", up("padding")],
  ["a bit more padding", up("padding")],
  ["a little bit more padding", up("padding")],
  ["less padding", down("padding")],
  ["more padding a touch", up("padding")],
  ["increase the padding", up("padding")],
  ["bump up the padding", up("padding")],
  ["padding bigger", up("padding")],
  ["less margin", down("margin")],
  ["more margin", up("margin")],
  ["bigger gap", up("gap")],
  ["reduce the gap", down("gap")],
  // Weight
  ["bolder", up("font-weight")],
  ["make this bolder", up("font-weight")],
  ["heavier", up("font-weight")],
  ["less bold", down("font-weight")],
  ["thinner", down("font-weight")],
  ["bolder text", up("font-weight")],
  ["more weight", up("font-weight")],
  // Radius
  ["rounder", up("border-radius")],
  ["more rounded", up("border-radius")],
  ["rounder corners", up("border-radius")],
  ["less rounded", down("border-radius")],
  ["sharper corners", down("border-radius")],
  ["more radius", up("border-radius")],
  ["smaller border radius", down("border-radius")],
  // Named tokens
  ["use space-3", token("space-3")],
  ["use color-danger", token("color-danger")],
  ["Use --color-danger", token("color-danger")],
  ["use var(--space-3)", token("space-3")],
  ["use the token radius-lg", token("radius-lg")],
  ["use @color-accent", token("color-accent")],
  ["padding space-3", token("space-3", "padding")],
  ["padding: space-3", token("space-3", "padding")],
  ["set padding to space-3", token("space-3", "padding")],
  ["space-3 padding", token("space-3", "padding")],
  ["margin space-5", token("space-5", "margin")],
  ["gap space-2", token("space-2", "gap")],
  ["background color-surface-muted", token("color-surface-muted", "background-color")],
  ["change the background to color-danger-bg", token("color-danger-bg", "background-color")],
  ["bg colour color-surface", token("color-surface", "background-color")],
  ["text colour color-danger", token("color-danger", "color")],
  ["color: color-ink-muted", token("color-ink-muted", "color")],
  ["use color-danger for the background", token("color-danger", "background-color")],
  ["use color-danger for the text", token("color-danger", "color")],
  ["radius radius-lg", token("radius-lg", "border-radius")],
  ["font size font-size-lg", token("font-size-lg", "font-size")],
  ["weight font-weight-semibold", token("font-weight-semibold", "font-weight")],
  ["font font-mono", token("font-mono", "font-family")],
  ["shadow shadow-card", token("shadow-card", "box-shadow")],
  // Not plain requests: two readings, more than one change, a scope, a raw value, a question, or prose
  ["lighter", null],
  ["darker", null],
  ["make it lighter", null],
  ["more space", null],
  ["more spacing", null],
  ["tighter", null],
  ["more room around it", null],
  ["much bigger", null],
  ["a lot more padding", null],
  ["way bigger", null],
  ["twice as big", null],
  ["bigger and bolder", null],
  ["more padding and less margin", null],
  ["bigger on mobile", null],
  ["more padding on hover", null],
  ["more padding on the left", null],
  ["more text", null],
  ["less text", null],
  ["bold", null],
  ["rounded", null],
  ["sharper", null],
  ["make it pop", null],
  ["make the button bigger", null],
  ["add padding", null],
  ["padding 12px", null],
  ["padding 3", null],
  ["set padding to 0", null],
  ["color red and bold", null],
  ["space-3", null],
  ["use the danger colour for errors only", null],
  ["use a card here", null],
  ["is this bigger?", null],
  ["why is the padding bigger", null],
  ["bigger\nand centred", null],
  ["center it", null],
  ["hide it", null],
  ["remove the padding", null],
  ["same padding as the card above", null],
  ["", null],
  ["   ", null],
];

describe("parseDirect (#1373)", () => {
  it("covers at least 40 phrases, with ones that must not match", () => {
    expect(PHRASES.length).toBeGreaterThanOrEqual(40);
    expect(PHRASES.filter(([, want]) => want === null).length).toBeGreaterThanOrEqual(20);
  });

  it.each(PHRASES)("%j", (text, want) => {
    expect(parseDirect(text)).toEqual(want);
  });

  it("leaves long prompts to the agent", () => {
    expect(parseDirect(`more padding ${"and then some ".repeat(8)}`)).toBeNull();
  });
});

const t = (name: string, value: string, file = "src/tokens.css"): Token => ({ name, value, file });

const TOKENS: Token[] = [
  t("--color-accent", "#2b59ff"),
  t("--color-ink", "#0e0f12"),
  t("--color-ink-muted", "#5b6070"),
  t("--color-surface", "#ffffff"),
  t("--color-surface-muted", "#f4f5f7"),
  t("--color-border", "#e3e5ea"),
  t("--color-danger", "#b42318"),
  t("--color-danger-bg", "#fdeceb"),
  t("--space-1", "4px"),
  t("--space-2", "8px"),
  t("--space-3", "12px"),
  t("--space-4", "16px"),
  t("--space-5", "24px"),
  t("--radius-sm", "4px"),
  t("--radius-md", "8px"),
  t("--radius-lg", "12px"),
  t("--font-sans", '"Geist", ui-sans-serif, system-ui'),
  t("--font-mono", '"Geist Mono", ui-monospace'),
  t("--font-size-sm", "13px"),
  t("--font-size-md", "14px"),
  t("--font-size-lg", "18px"),
  t("--font-weight-regular", "400"),
  t("--font-weight-medium", "500"),
  t("--font-weight-semibold", "600"),
  t("--shadow-card", "0 1px 2px rgba(14, 15, 18, 0.06)"),
];

const STYLE = {
  padding: "8px",
  margin: "0px",
  gap: "normal",
  "font-size": "14px",
  "font-weight": "500",
  "line-height": "20px",
  "letter-spacing": "normal",
  "font-family": '"Geist", ui-sans-serif, system-ui',
  color: "rgb(14, 15, 18)",
  "background-color": "rgba(0, 0, 0, 0)",
  "border-radius": "8px",
  "box-shadow": "none",
};

/** A heading with text and no fill. */
const HEADING: DirectContext = { tokens: TOKENS, style: STYLE, tag: "h2", text: "Invoices" };
/** A filled box with no text of its own. */
const BOX: DirectContext = { tokens: TOKENS, style: { ...STYLE, "background-color": "rgb(255, 255, 255)" }, tag: "div", text: "" };
/** A button: text and a fill. */
const BUTTON: DirectContext = { tokens: TOKENS, style: { ...STYLE, padding: "8px 16px", "background-color": "rgb(43, 89, 255)" }, tag: "button", text: "Save" };

/** What a request becomes on an element: `[label, value written]`, or null (the agent gets it). */
const PLANS: Array<[string, DirectContext, [string, string] | null]> = [
  // Relative words step the token scale from the computed value
  ["bigger", HEADING, ["font-size: font-size-md → font-size-lg", "var(--font-size-lg)"]],
  ["a bit smaller", HEADING, ["font-size: font-size-md → font-size-sm", "var(--font-size-sm)"]],
  ["more padding", HEADING, ["padding: space-2 → space-3", "var(--space-3)"]],
  ["less padding", HEADING, ["padding: space-2 → space-1", "var(--space-1)"]],
  ["more padding", BUTTON, ["padding: space-2 space-4 → space-3 space-5", "var(--space-3) var(--space-5)"]],
  ["bolder", HEADING, ["font-weight: font-weight-medium → font-weight-semibold", "var(--font-weight-semibold)"]],
  ["less bold", HEADING, ["font-weight: font-weight-medium → font-weight-regular", "var(--font-weight-regular)"]],
  ["rounder", BOX, ["border-radius: radius-md → radius-lg", "var(--radius-lg)"]],
  ["less rounded", BOX, ["border-radius: radius-md → radius-sm", "var(--radius-sm)"]],
  ["more margin", HEADING, ["margin: 0px → space-1", "var(--space-1)"]],
  ["bigger text", BUTTON, ["font-size: font-size-md → font-size-lg", "var(--font-size-lg)"]],
  // A value between two steps goes to the next step in that direction
  ["more padding", { ...HEADING, style: { ...STYLE, padding: "10px" } }, ["padding: 10px → space-3", "var(--space-3)"]],
  // Named tokens
  ["padding space-4", HEADING, ["padding: space-2 → space-4", "var(--space-4)"]],
  ["use space-3", HEADING, ["padding: space-2 → space-3", "var(--space-3)"]],
  ["use color-danger", HEADING, ["color: color-ink → color-danger", "var(--color-danger)"]],
  ["use danger", HEADING, ["color: color-ink → color-danger", "var(--color-danger)"]],
  ["use color-danger", BOX, ["background-color: color-surface → color-danger", "var(--color-danger)"]],
  ["use color-surface-muted", BUTTON, ["background-color: color-accent → color-surface-muted", "var(--color-surface-muted)"]],
  ["use color-ink-muted", BUTTON, ["color: color-ink → color-ink-muted", "var(--color-ink-muted)"]],
  ["background color-danger-bg", HEADING, ["background-color: rgba(0, 0, 0, 0) → color-danger-bg", "var(--color-danger-bg)"]],
  ["use radius-lg", BOX, ["border-radius: radius-md → radius-lg", "var(--radius-lg)"]],
  ["radius lg", BOX, ["border-radius: radius-md → radius-lg", "var(--radius-lg)"]],
  ["use font-size-lg", HEADING, ["font-size: font-size-md → font-size-lg", "var(--font-size-lg)"]],
  ["use font-weight-semibold", HEADING, ["font-weight: font-weight-medium → font-weight-semibold", "var(--font-weight-semibold)"]],
  ["use font-mono", HEADING, ["font-family: font-sans → font-mono", "var(--font-mono)"]],
  ["use shadow-card", BOX, ["box-shadow: none → shadow-card", "var(--shadow-card)"]],
  // Never a guess
  ["bigger", BOX, null], // a box: its type, its padding or its width?
  ["bigger", BUTTON, null],
  ["bigger", { ...HEADING, text: "" }, null],
  ["bigger", { ...HEADING, after: "add a soft shadow" }, null], // refining: more of that shadow, or bigger type?
  ["bigger", { ...HEADING, after: "a bit bigger" }, ["font-size: font-size-md → font-size-lg", "var(--font-size-lg)"]], // after a plain request it is plain
  ["bolder", { ...HEADING, after: "add a soft shadow" }, ["font-weight: font-weight-medium → font-weight-semibold", "var(--font-weight-semibold)"]], // names its property
  ["use color-danger", BUTTON, null], // text or fill?
  ["use color-border", HEADING, null], // a border colour
  ["use space-3", { ...HEADING, style: { ...STYLE, margin: "16px" } }, null], // padding or margin?
  ["use space-3", { ...HEADING, style: { ...STYLE, padding: "0px" } }, null], // nothing to replace
  ["use space-9", HEADING, null], // no such token
  ["use md", HEADING, null], // radius-md or font-size-md?
  ["padding space-2", HEADING, null], // already that
  ["bolder", { ...HEADING, style: { ...STYLE, "font-weight": "600" } }, null], // top of the scale
  ["bolder", { ...HEADING, tokens: TOKENS.filter((x) => !x.name.includes("weight")) }, null], // no scale in this project
  ["more padding", { ...HEADING, style: {} }, null], // the element's style isn't known yet
  ["make it pop", HEADING, null],
];

describe("planDirect (#1373)", () => {
  it.each(PLANS)("%j", (text, ctx, want) => {
    const plan = planDirect(text, ctx);
    expect(plan ? [plan.label, plan.change.value] : null).toEqual(want);
  });

  it("carries the token and the computed value it started from", () => {
    expect(planDirect("more padding", HEADING)).toEqual({
      change: { prop: "padding", value: "var(--space-3)", token: "--space-3" },
      from: "8px",
      label: "padding: space-2 → space-3",
    });
  });

  it("steps Tailwind's scale, referenced with its value as the fallback", () => {
    const tw = [t("--spacing-2", "8px", "tailwind"), t("--spacing-3", "12px", "tailwind"), t("--spacing-4", "16px", "tailwind")];
    registerTokenFallbacks(tw);
    expect(planDirect("more padding", { ...HEADING, tokens: tw })).toEqual({
      change: { prop: "padding", value: "var(--spacing-3, 12px)", token: "--spacing-3" },
      from: "8px",
      label: "padding: spacing-2 → spacing-3",
    });
  });
});

describe("findToken", () => {
  it("takes the exact name, else the only token that ends with it", () => {
    expect(findToken("space-3", TOKENS)?.name).toBe("--space-3");
    expect(findToken("SPACE-3", TOKENS)?.name).toBe("--space-3");
    expect(findToken("danger", TOKENS)?.name).toBe("--color-danger");
    expect(findToken("surface", TOKENS)?.name).toBe("--color-surface");
    expect(findToken("md", TOKENS)).toBeNull();
    expect(findToken("3", TOKENS)).toBeNull();
    expect(findToken("nope", TOKENS)).toBeNull();
  });
});

describe("directNeedsAgent", () => {
  it("hands refusals the agent can do to the agent, and keeps the rest as errors", () => {
    for (const r of ["expression", "no-classname", "no-class", "no-rule", "ambiguous", "shared", "mismatch", "not-found"])
      expect(directNeedsAgent(r)).toBe(true);
    // "unchanged": the source already has the value, so there is nothing for an agent to do (#312).
    for (const r of ["busy", "invalid", "out-of-scope", "unchanged", undefined]) expect(directNeedsAgent(r)).toBe(false);
  });
});
