/**
 * Accessibility guardrail (#281): WCAG 2.x contrast math, the design tokens a
 * colour is, the nearest tokens that would pass, and whether an edit made the
 * contrast of an element worse.
 *
 * Pure: no imports, no DOM, so the UI imports it in the browser as
 * `@inspa/core/contrast`. The overlay reports the raw facts (computed
 * `color`, the element's and its ancestors' `background-color`, font size and
 * weight: `A11yFacts` in the overlay protocol); everything is computed here.
 */

/** Same shape as the agent's `DesignToken` (name + value); declared here so this module has no imports. */
export interface ContrastToken {
  name: string;
  value: string;
}

/** `[r, g, b, a]`: channels 0..255, alpha 0..1. */
export type Rgba = readonly [number, number, number, number];
/** `[r, g, b]`, 0..255. */
export type RgbTriple = readonly [number, number, number];

const WHITE: RgbTriple = [255, 255, 255];

/** WCAG 2.x thresholds: AA / AAA for normal and large text. */
export const WCAG = {
  aa: { normal: 4.5, large: 3 },
  aaa: { normal: 7, large: 4.5 },
} as const;

export type WcagLevel = "AA" | "AAA";

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function alphaOf(p: string | undefined): number {
  if (p === undefined) return 1;
  const n = p.endsWith("%") ? parseFloat(p) / 100 : parseFloat(p);
  return Number.isFinite(n) ? clamp(n, 0, 1) : 1;
}

function hslToRgb(h: number, s: number, l: number): RgbTriple {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x] : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x];
  return [r, g, b].map((n) => Math.round((n + m) * 255)) as unknown as RgbTriple;
}

/**
 * Parse a CSS colour with its alpha: `#rgb[a]`, `#rrggbb[aa]`, `rgb[a](…)` (comma or
 * space syntax, `/ alpha`), `hsl[a](…)`, `transparent`, `white`, `black`.
 * Undefined for anything else (named colours, `color-mix`, `oklch`, `var(…)`).
 */
export function parseRgba(value: string): Rgba | undefined {
  const v = value.trim().toLowerCase();
  if (v === "transparent") return [0, 0, 0, 0];
  if (v === "white") return [255, 255, 255, 1];
  if (v === "black") return [0, 0, 0, 1];
  let m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(v);
  if (m) {
    let hex = m[1]!;
    if (hex.length <= 4) hex = [...hex].map((c) => c + c).join("");
    const [r, g, b] = [0, 2, 4].map((k) => parseInt(hex.slice(k, k + 2), 16)) as [number, number, number];
    const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
    return [r, g, b, a];
  }
  m = /^(rgba?|hsla?)\(([^()]*)\)$/.exec(v);
  if (!m) return undefined;
  const parts = m[2]!.split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return undefined;
  const a = alphaOf(parts[3]);
  if (m[1]!.startsWith("rgb")) {
    const rgb = parts.slice(0, 3).map((p) => (p.endsWith("%") ? (parseFloat(p) / 100) * 255 : parseFloat(p)));
    if (rgb.some((n) => !Number.isFinite(n))) return undefined;
    const [r, g, b] = rgb.map((n) => Math.round(clamp(n, 0, 255))) as [number, number, number];
    return [r, g, b, a];
  }
  const h = parseFloat(parts[0]!);
  const s = parseFloat(parts[1]!) / 100;
  const l = parseFloat(parts[2]!) / 100;
  if (![h, s, l].every(Number.isFinite)) return undefined;
  const [r, g, b] = hslToRgb(h, clamp(s, 0, 1), clamp(l, 0, 1));
  return [r, g, b, a];
}

/** `top` (with its alpha) painted over the opaque `bottom`. */
export function composite(top: Rgba, bottom: RgbTriple): RgbTriple {
  const a = top[3];
  return [0, 1, 2].map((i) => Math.round(top[i]! * a + bottom[i]! * (1 - a))) as unknown as RgbTriple;
}

/**
 * The colour actually behind an element: its own `background-color` and its
 * ancestors' (innermost first, as the overlay sends them), composited from the
 * first opaque one outwards (or `base`, the canvas, white by default) down to the
 * element. Unparsable entries are skipped.
 */
export function effectiveBackground(layers: readonly string[], base: RgbTriple = WHITE): RgbTriple {
  const parsed = layers.map(parseRgba).filter((c): c is Rgba => !!c && c[3] > 0);
  const firstOpaque = parsed.findIndex((c) => c[3] >= 1);
  const stack = firstOpaque === -1 ? parsed : parsed.slice(0, firstOpaque + 1);
  let out = base;
  for (let i = stack.length - 1; i >= 0; i--) out = composite(stack[i]!, out);
  return out;
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance, 0 (black) .. 1 (white). */
export function relativeLuminance(rgb: RgbTriple): number {
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

/** WCAG contrast ratio of two opaque colours, 1..21. */
export function contrastRatio(a: RgbTriple, b: RgbTriple): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** `#rrggbb` for an opaque colour. */
export function toHex(rgb: RgbTriple): string {
  return `#${rgb.map((n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0")).join("")}`;
}

function px(v: string | number | undefined): number {
  if (typeof v === "number") return v;
  const n = parseFloat(v ?? "");
  return Number.isFinite(n) ? n : 16;
}

function weight(v: string | number | undefined): number {
  if (typeof v === "number") return v;
  if (v === "bold" || v === "bolder") return 700;
  const n = parseFloat(v ?? "");
  return Number.isFinite(n) ? n : 400;
}

/** WCAG "large text": at least 24px (18pt), or at least 18.66px (14pt) and bold (700+). */
export function isLargeText(fontSize: string | number | undefined, fontWeight: string | number | undefined): boolean {
  const size = px(fontSize);
  return size >= 24 || (size >= 18.66 && weight(fontWeight) >= 700);
}

/** What the overlay reports about the selected element's colours (a subset of `A11yFacts`). */
export interface ContrastInput {
  /** Computed `color`. */
  color: string;
  /** Computed `background-color` of the element, then each ancestor's, innermost first. */
  backgrounds: readonly string[];
  /** Computed `font-size`, e.g. `14px`. */
  fontSize?: string;
  /** Computed `font-weight`, e.g. `600`. */
  fontWeight?: string;
}

export interface ContrastResult {
  /** Contrast ratio, rounded to 2 decimals. */
  ratio: number;
  /** Text colour as painted (its alpha composited over the background), `#rrggbb`. */
  foreground: string;
  /** The background as painted behind the text, `#rrggbb`. */
  background: string;
  /** WCAG large text (lower thresholds). */
  large: boolean;
  /** Passes AA / AAA at this element's text size. */
  aa: boolean;
  aaa: boolean;
  /** Pass/fail for both sizes, for the table. */
  normal: { aa: boolean; aaa: boolean };
  largeText: { aa: boolean; aaa: boolean };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function levels(ratio: number): { normal: { aa: boolean; aaa: boolean }; largeText: { aa: boolean; aaa: boolean } } {
  // Compare the rounded ratio, as tools report it (4.496 shows as 4.5 and passes).
  const r = round2(ratio);
  return {
    normal: { aa: r >= WCAG.aa.normal, aaa: r >= WCAG.aaa.normal },
    largeText: { aa: r >= WCAG.aa.large, aaa: r >= WCAG.aaa.large },
  };
}

/** Contrast of the element's text against what is painted behind it; undefined when the colour can't be read. */
export function checkContrast(input: ContrastInput): ContrastResult | undefined {
  const fg = parseRgba(input.color);
  if (!fg) return undefined;
  const bg = effectiveBackground(input.backgrounds);
  const text = composite(fg, bg);
  const ratio = contrastRatio(text, bg);
  const large = isLargeText(input.fontSize, input.fontWeight);
  const l = levels(ratio);
  const at = large ? l.largeText : l.normal;
  return { ratio: round2(ratio), foreground: toHex(text), background: toHex(bg), large, aa: at.aa, aaa: at.aaa, ...l };
}

/** `3.2:1`. */
export function formatRatio(ratio: number): string {
  return `${round2(ratio).toFixed(2).replace(/\.?0+$/, "")}:1`;
}

/** Colour tokens: those whose value parses as a colour, with it. */
function colorTokens(tokens: readonly ContrastToken[]): Array<{ name: string; rgb: RgbTriple; alpha: number }> {
  const out: Array<{ name: string; rgb: RgbTriple; alpha: number }> = [];
  for (const t of tokens) {
    const c = parseRgba(t.value);
    if (c) out.push({ name: t.name, rgb: [c[0], c[1], c[2]], alpha: c[3] });
  }
  return out;
}

/** The colour tokens whose value is exactly this (opaque) colour, e.g. `rgb(43, 89, 255)` → `--color-accent`. */
export function tokensForColor(value: string, tokens: readonly ContrastToken[]): string[] {
  const c = parseRgba(value);
  if (!c) return [];
  return colorTokens(tokens)
    .filter((t) => t.alpha === c[3] && t.rgb[0] === c[0] && t.rgb[1] === c[1] && t.rgb[2] === c[2])
    .map((t) => t.name);
}

export interface ContrastSuggestion {
  /** Token name. */
  token: string;
  /** Contrast it would give, rounded. */
  ratio: number;
}

export interface SuggestOptions {
  /** Which colour changes: the text (`color`) or the background (`background-color`). */
  change: "color" | "background-color";
  /** The current contrast facts. */
  input: ContrastInput;
  tokens: readonly ContrastToken[];
  /** Level to reach; default AA. */
  level?: WcagLevel;
  /** At most this many; default 3. */
  limit?: number;
}

function distance(a: RgbTriple, b: RgbTriple): number {
  return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
}

/**
 * The colour tokens that would make the element pass (`level`, at its text size),
 * nearest to the current colour first, so the suggestion changes the look least.
 * Only opaque tokens are offered.
 */
export function passingTokens({ change, input, tokens, level = "AA", limit = 3 }: SuggestOptions): ContrastSuggestion[] {
  const large = isLargeText(input.fontSize, input.fontWeight);
  const need = (level === "AAA" ? WCAG.aaa : WCAG.aa)[large ? "large" : "normal"];
  const bg = effectiveBackground(input.backgrounds);
  const fg = parseRgba(input.color);
  if (!fg) return [];
  const current = change === "color" ? composite(fg, bg) : bg;
  const out: Array<ContrastSuggestion & { d: number }> = [];
  for (const t of colorTokens(tokens)) {
    if (t.alpha < 1) continue;
    const ratio =
      change === "color" ? contrastRatio(t.rgb, bg) : contrastRatio(composite(fg, t.rgb), t.rgb);
    if (round2(ratio) < need) continue;
    out.push({ token: t.name, ratio: round2(ratio), d: distance(t.rgb, current) });
  }
  return out
    .sort((a, b) => a.d - b.d || b.ratio - a.ratio)
    .slice(0, limit)
    .map(({ token, ratio }) => ({ token, ratio }));
}

export interface ContrastRegression {
  before: number;
  after: number;
  /** The level the element now fails (it passed it before, or got worse while failing it). */
  fails: WcagLevel;
  large: boolean;
  foreground: string;
  background: string;
}

/**
 * Did an edit make an element's contrast worse in a way that matters? Yes when the
 * ratio went down and the element now fails AA at its text size (or, if it still
 * passes AA, it lost AAA it had). Small drops that stay above the line are fine.
 */
export function contrastRegression(before: ContrastInput, after: ContrastInput): ContrastRegression | null {
  const b = checkContrast(before);
  const a = checkContrast(after);
  if (!b || !a || a.ratio >= b.ratio) return null;
  const common = { before: b.ratio, after: a.ratio, large: a.large, foreground: a.foreground, background: a.background };
  if (!a.aa) return { ...common, fails: "AA" };
  if (b.aaa && !a.aaa) return { ...common, fails: "AAA" };
  return null;
}

/** One line for an edit result: `Contrast dropped 5.1:1 → 1:1 — now fails WCAG AA (normal text)`. */
export function regressionText(r: ContrastRegression): string {
  return `Contrast dropped ${formatRatio(r.before)} → ${formatRatio(r.after)} — now fails WCAG ${r.fails} (${r.large ? "large" : "normal"} text)`;
}

/** A text/background pair below WCAG AA in a handoff's changed code (#466; found by `checkContrastDiff`). */
export interface ContrastFinding {
  /** File path as given in `after` (forward slashes). */
  file: string;
  /** 1-based line of the text-colour declaration in the *after* contents. */
  line: number;
  /** Text colour as written, e.g. `#999` or `var(--color-muted)`. */
  foreground: string;
  /** Background as written. */
  background: string;
  /** Contrast ratio, rounded to 2 decimals. */
  ratio: number;
  /** The AA ratio it needed: 4.5, or 3 for large text. */
  required: number;
  /** Large text (lower threshold). */
  large: boolean;
  /** Nearest token that passes, and which property to set it on. */
  suggestion?: { property: "color" | "background-color"; token: string; ratio: number };
}

/** Markdown/plain one-liner: `` `#999` on `#fff` is 2.85:1, needs 4.5:1 → use `--color-text` for color ``. */
export function contrastFindingText(f: ContrastFinding, code: (s: string) => string = (s) => `\`${s}\``): string {
  const fix = f.suggestion
    ? ` → use ${code(f.suggestion.token)} for ${f.suggestion.property} (${formatRatio(f.suggestion.ratio)})`
    : " (no passing token)";
  return `${code(f.foreground)} on ${code(f.background)} is ${formatRatio(f.ratio)}, needs ${formatRatio(f.required)}${f.large ? " (large text)" : ""}${fix}`;
}
