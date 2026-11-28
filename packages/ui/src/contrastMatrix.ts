/**
 * Colour contrast matrix (#506): every text/background pair of the project's colour tokens with
 * its WCAG ratio, from the tokens alone (no app code, no agent). Pure; the math is
 * `@inspa/core/contrast` (the same as the Inspector's #281 and the page audit's #351).
 *
 * - Aliases (`--color-text: var(--color-ink)`) are resolved through the token list, with the
 *   `var()` fallback when the name is unknown; cycles and unknown names are "unresolvable".
 * - A token is a colour when its resolved value parses as one (`#hex`, `rgb()`, `hsl()`, …).
 *   Colour-looking values the math can't read (`oklch()`, `color-mix()`) are listed as
 *   unresolvable rather than guessed.
 * - A translucent foreground is composited over the background; a translucent background over
 *   white (the canvas), as the page audit does.
 * - "Used on this page" pairs come from the overlay's audit facts (`inspa:audit`): each text
 *   colour and the background painted behind it, matched to tokens by exact value.
 */
import {
  composite,
  contrastRatio,
  effectiveBackground,
  parseRgba,
  toHex,
  WCAG,
  type Rgba,
  type RgbTriple,
} from "@inspa/core/contrast";
import { tokenKind } from "./tokens.js";

export interface MatrixTokenInput {
  name: string;
  value: string;
}

export interface MatrixColor {
  name: string;
  /** The value as written (may be an alias). */
  value: string;
  /** The resolved colour value, e.g. `#2b59ff` (same as `value` without an alias). */
  resolved: string;
  /** Resolved through at least one `var()`. */
  alias: boolean;
  rgb: RgbTriple;
  alpha: number;
}

export interface Unresolvable {
  name: string;
  value: string;
  reason: string;
}

export interface MatrixCell {
  fg: string;
  bg: string;
  /** Rounded to 2 decimals. */
  ratio: number;
  /** AA normal text (4.5), AA large text (3), AAA normal text (7). */
  aa: boolean;
  aaLarge: boolean;
  aaa: boolean;
}

export interface ContrastMatrix {
  colors: MatrixColor[];
  unresolvable: Unresolvable[];
  /** `cells[i][j]`: `colors[i]` as text on `colors[j]` as background. */
  cells: MatrixCell[][];
}

const WHITE: RgbTriple = [255, 255, 255];
const VAR = /^var\(\s*(--[\w-]+)\s*(?:,\s*([\s\S]*))?\)$/;
const COLORISH = /^(#|(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|hwb|color|color-mix|light-dark)\()/i;
const NOT_COLOR_NAME = /(space|spacing|gap|gutter|inset|pad|margin|radius|rounded|font|family|size|weight|leading|line-height|tracking|shadow|elevation|duration|ease|z-index|breakpoint|width|height)/i;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

type Resolved = { ok: true; value: string; alias: boolean } | { ok: false; reason: string };

/** Follow `var()` aliases through the token list (and their fallbacks); detects cycles. */
export function resolveValue(value: string, byName: ReadonlyMap<string, string>, seen: ReadonlySet<string> = new Set()): Resolved {
  const v = value.trim();
  const m = VAR.exec(v);
  if (!m) return { ok: true, value: v, alias: false };
  const name = m[1]!;
  const fallback = m[2]?.trim();
  if (seen.has(name)) return { ok: false, reason: `circular alias through ${name}` };
  const target = byName.get(name);
  if (target !== undefined) {
    const r = resolveValue(target, byName, new Set([...seen, name]));
    return r.ok ? { ...r, alias: true } : r;
  }
  if (fallback) {
    const r = resolveValue(fallback, byName, seen);
    return r.ok ? { ...r, alias: true } : r;
  }
  return { ok: false, reason: `${name} is not a token` };
}

/** Pass/fail for one ratio (compared rounded, as tools report it). */
export function grade(ratio: number): Pick<MatrixCell, "ratio" | "aa" | "aaLarge" | "aaa"> {
  const r = round2(ratio);
  return { ratio: r, aa: r >= WCAG.aa.normal, aaLarge: r >= WCAG.aa.large, aaa: r >= WCAG.aaa.normal };
}

/** The colour tokens (aliases resolved) and those that look like colours but can't be computed. */
export function colorTokens(tokens: readonly MatrixTokenInput[]): { colors: MatrixColor[]; unresolvable: Unresolvable[] } {
  const byName = new Map<string, string>();
  for (const t of tokens) if (!byName.has(t.name)) byName.set(t.name, t.value);
  const colors: MatrixColor[] = [];
  const unresolvable: Unresolvable[] = [];
  const done = new Set<string>();
  for (const t of tokens) {
    if (done.has(t.name)) continue;
    done.add(t.name);
    const r = resolveValue(t.value, byName, new Set([t.name]));
    if (!r.ok) {
      // A broken alias: list it when it could be a colour (not a spacing/font/… token).
      if (!NOT_COLOR_NAME.test(t.name)) unresolvable.push({ name: t.name, value: t.value, reason: r.reason });
      continue;
    }
    const c = parseRgba(r.value);
    if (c) {
      colors.push({ name: t.name, value: t.value, resolved: r.value, alias: r.alias, rgb: [c[0], c[1], c[2]], alpha: c[3] });
      continue;
    }
    if (COLORISH.test(r.value) || tokenKind({ name: t.name, value: r.value }) === "color") {
      unresolvable.push({ name: t.name, value: t.value, reason: `can't compute contrast for ${r.value}` });
    }
  }
  return { colors, unresolvable };
}

/** Contrast of `fg` as text on `bg` as background. */
export function pairRatio(fg: MatrixColor, bg: MatrixColor): number {
  const back = bg.alpha >= 1 ? bg.rgb : composite([...bg.rgb, bg.alpha] as Rgba, WHITE);
  const text = fg.alpha >= 1 ? fg.rgb : composite([...fg.rgb, fg.alpha] as Rgba, back);
  return contrastRatio(text, back);
}

/** The whole matrix: every colour token as text (rows) on every one as background (columns). */
export function contrastMatrix(tokens: readonly MatrixTokenInput[]): ContrastMatrix {
  const { colors, unresolvable } = colorTokens(tokens);
  const cells = colors.map((fg) => colors.map((bg) => ({ fg: fg.name, bg: bg.name, ...grade(pairRatio(fg, bg)) })));
  return { colors, unresolvable, cells };
}

/** `fg|bg`. */
export const pairKey = (fg: string, bg: string): string => `${fg}|${bg}`;

/** What the overlay's audit reports about an element's text colour (`AuditElement.contrast`). */
export interface PageContrastFact {
  color: string;
  backgrounds: readonly string[];
}

function sameColor(c: MatrixColor, rgb: RgbTriple, alpha: number): boolean {
  return Math.abs(c.alpha - alpha) < 0.01 && c.rgb[0] === rgb[0] && c.rgb[1] === rgb[1] && c.rgb[2] === rgb[2];
}

/**
 * The token pairs the page actually paints: each text colour and the background behind it,
 * matched to colour tokens by exact value (a value two tokens share gives both pairs).
 * The background is matched as painted (`effectiveBackground`), so a translucent layer over a
 * token surface counts only if it lands on a token value.
 */
export function pagePairs(facts: readonly PageContrastFact[], colors: readonly MatrixColor[]): Set<string> {
  const out = new Set<string>();
  for (const f of facts) {
    const fg = parseRgba(f.color);
    if (!fg) continue;
    const bg = effectiveBackground(f.backgrounds);
    const fgTokens = colors.filter((c) => sameColor(c, [fg[0], fg[1], fg[2]], fg[3]));
    if (!fgTokens.length) continue;
    // The background: the first opaque layer as declared (a token) or the composite as painted.
    const bgHex = toHex(bg);
    const bgTokens = colors.filter((c) => c.alpha >= 1 && toHex(c.rgb) === bgHex);
    for (const a of fgTokens) for (const b of bgTokens) out.add(pairKey(a.name, b.name));
  }
  return out;
}

export interface MatrixView {
  /** Row/column colours that still have a visible cell. */
  rows: MatrixColor[];
  cols: MatrixColor[];
  /** Whether a cell is shown (filtered cells are blank). */
  visible: (fg: string, bg: string) => boolean;
  /** Visible cells, and how many of them fail AA normal text. */
  shown: number;
  failing: number;
}

/**
 * The matrix after the toggles: "Only failing pairs" (AA normal text) and "Only pairs used on
 * this page" (`used`, or no filter when null). Rows and columns with nothing left are dropped;
 * a token on itself (ratio 1) is never counted as a failing pair.
 */
export function filterMatrix(m: ContrastMatrix, opts: { onlyFailing?: boolean; used?: ReadonlySet<string> | null }): MatrixView {
  const keep = new Set<string>();
  let failing = 0;
  m.cells.forEach((row) =>
    row.forEach((c) => {
      if (c.fg === c.bg) return;
      if (opts.onlyFailing && c.aa) return;
      if (opts.used && !opts.used.has(pairKey(c.fg, c.bg))) return;
      keep.add(pairKey(c.fg, c.bg));
      if (!c.aa) failing++;
    }),
  );
  const filtered = !!opts.onlyFailing || !!opts.used;
  const rowNames = new Set<string>();
  const colNames = new Set<string>();
  for (const k of keep) {
    const [fg, bg] = k.split("|") as [string, string];
    rowNames.add(fg);
    colNames.add(bg);
  }
  return {
    rows: filtered ? m.colors.filter((c) => rowNames.has(c.name)) : m.colors,
    cols: filtered ? m.colors.filter((c) => colNames.has(c.name)) : m.colors,
    visible: (fg, bg) => (filtered ? keep.has(pairKey(fg, bg)) : true),
    shown: keep.size,
    failing,
  };
}
