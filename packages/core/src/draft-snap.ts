/**
 * Drafts speak the repo's tokens (#1538, master doc › PM-Specs-DX › DX-10): Make it real refuses nothing, but every
 * off-token value in the draft's take is either snapped onto the project's token (a colour within ΔE 2 of a colour
 * token, a length within 2 px of a token of its scale) or reported, file and line, in what Make it real returns.
 *
 * {@link snapDraftToTokens} finds the off-token values with the design check's own matcher (`checkDiff`), so "0
 * off-token values" here means 0 in the check pass. A snapped value becomes `var(--token)`; a unitless JSX length
 * (`borderRadius: 6`) becomes the string `"var(--token)"` so the code still parses. Pure: text in, text out.
 *
 * Tokens come from TK-1's one model (#1751, `GET /api/tokens/model`, core `readTokenModel`): each entry's value per
 * mode, so a value in a dark block (`.dark .card`, `[data-theme="dark"] …`, `@media (prefers-color-scheme: dark)`)
 * snaps onto the token's dark value, and an alias (`--button-bg: var(--color-accent)`) is matched by what it resolves
 * to and chosen over its target. A plain `{ name, value }` list still works (a `var(--x)` value resolves in the list).
 */
import { checkDiff, parseColor, type Finding, type TokenInput } from "./guardrails/offSystem.js";
import { selectorTheme } from "./token-themes.js";

/** A colour is snapped onto a token when its CIE76 ΔE (CIELAB distance) is at most this. */
export const SNAP_DELTA_E = 2;
/** A spacing, font-size or radius is snapped onto a token of its scale when it is at most this many px away. */
export const SNAP_PX = 2;

type Rgb = readonly [number, number, number];
type Lab = readonly [number, number, number];

export interface SnappedValue {
  file: string;
  /** 1-based line of the value. */
  line: number;
  kind: Finding["kind"];
  /** The value as it was written. */
  value: string;
  /** The token it now uses (`--brand-500`). */
  token: string;
  /** How far the value was from the token: ΔE for a colour, px for a length. */
  distance: number;
}

export interface DraftSnap {
  /** Each file's text with the snapped values replaced (files with nothing to snap are unchanged). */
  files: Record<string, string>;
  /** Values moved onto a token. */
  snapped: SnappedValue[];
  /** Off-token values left as they are: no token close enough. Each one is listed in the plan. */
  left: Finding[];
}

const VALUE_KINDS = new Set<Finding["kind"]>(["color", "spacing", "font-size", "radius"]);

/** Token names of each length scale, as the matcher reads them. */
const LENGTH_FAMILY: Record<"spacing" | "font-size" | "radius", RegExp> = {
  spacing: /(^|[^a-z])spac(e|ing)([^a-z]|$)/i,
  "font-size": /font-?size|(^|[-_.])text-(xs|sm|md|base|lg|xl|\dxl)/i,
  radius: /radius|rounded|corner/i,
};

/**
 * One entry of TK-1's token model as the drafts read it (`TokenModelEntry` from `readTokenModel`, the reply of
 * `GET /api/tokens/model`): its value as written per mode (`base` first, then theme ids such as `dark`). Only the
 * fields the snap needs, so the editor can pass the route's reply as is.
 */
export interface ModelToken {
  name: string;
  /** The value as written, per mode; a mode left out inherits `base`. */
  values: Readonly<Record<string, string>>;
  /** With `?usages=1`: every line that uses it. An alias the repo uses more is chosen first. */
  usages?: readonly unknown[];
}

/** Tokens the snap reads: TK-1's model entries, a `{ name, value }` list (or both mixed), or a `{ name: value }` map. */
export type SnapTokens = TokenInput | ReadonlyArray<ModelToken | { name: string; value: string }>;

/** The mode of a token's base value (`:root`, `@theme`), as TK-1's model names it. */
export const BASE_MODE = "base";

/** A token as one mode sees it: its value at the end of its alias chain. */
export interface ModeToken {
  name: string;
  /** The resolved value in that mode (`#2f4ac0`, `16px`). */
  value: string;
  /** How many tokens its value points through: 0 for a literal, 2 for `--button-bg` → `--color-accent` → `--brand-600`. */
  depth: number;
  /** Lines that use it, when the model says (`usages`); else 0. */
  uses: number;
}

/** The token a value points at: `var(--x)` / `var(--x, fallback)` or a W3C `{a.b}` reference; else null (as core's `tokenAliasTarget`). */
function aliasTarget(value: string): string | null {
  const v = value.trim();
  const css = /^var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,[\s\S]*)?\)$/.exec(v);
  if (css) return css[1]!;
  const json = /^\{([^{}]+)\}$/.exec(v);
  return json ? `--${json[1]!.split(".").join("-")}` : null;
}

const MAX_CHAIN = 32;

/**
 * Every token as `mode` sees it (default {@link BASE_MODE}): a mode a token doesn't set inherits its base value, and an
 * alias resolves through its target's value in that same mode, so `--color-accent: var(--brand-600)` is brand-600's
 * dark value in `dark`. A token whose chain ends nowhere (an unknown target, a cycle) keeps its last value.
 */
export function tokensForMode(tokens: SnapTokens, mode: string = BASE_MODE): ModeToken[] {
  const raw: Array<{ name: string; values: Readonly<Record<string, string>>; uses: number }> = Array.isArray(tokens)
    ? (tokens as ReadonlyArray<ModelToken | { name: string; value: string }>).map((t) =>
        "values" in t && t.values
          ? { name: t.name, values: t.values, uses: Array.isArray(t.usages) ? t.usages.length : 0 }
          : { name: t.name, values: { [BASE_MODE]: (t as { value: string }).value }, uses: 0 },
      )
    : Object.entries(tokens as Readonly<Record<string, string>>).map(([name, value]) => ({
        name: name.startsWith("--") ? name : `--${name}`,
        values: { [BASE_MODE]: value },
        uses: 0,
      }));
  const byName = new Map<string, (typeof raw)[number]>();
  for (const t of raw) if (!byName.has(t.name)) byName.set(t.name, t);
  const valueIn = (t: (typeof raw)[number]) => t.values[mode] ?? t.values[BASE_MODE] ?? Object.values(t.values)[0] ?? "";
  return raw.map((t) => {
    let value = valueIn(t);
    let depth = 0;
    const seen = new Set([t.name]);
    for (let target = aliasTarget(value); target && depth < MAX_CHAIN; target = aliasTarget(value)) {
      const next = byName.get(target);
      if (!next || seen.has(target)) break;
      seen.add(target);
      depth++;
      value = valueIn(next);
    }
    return { name: t.name, value, depth, uses: t.uses };
  });
}

/**
 * Of two tokens at the same distance, the one a draft should name: an alias over a literal (the repo writes
 * `--color-accent`, not the `--brand-600` it points to), then the one the repo uses more (`usages`), then the longer
 * chain (`--button-bg` → `--color-accent` → …), then the first listed. True when `a` beats `b`.
 */
export function preferToken(a: ModeToken, b: ModeToken): boolean {
  if (a.depth > 0 !== b.depth > 0) return a.depth > 0;
  if (a.uses !== b.uses) return a.uses > b.uses;
  return a.depth > b.depth;
}

/** `13px` → 13, `0.875rem` → 14, `6` → 6; NaN for anything else. */
export function toPx(value: string): number {
  const m = /^\s*(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem)?\s*$/i.exec(value);
  if (!m) return NaN;
  return m[2]?.toLowerCase() === "rem" ? Number(m[1]) * 16 : Number(m[1]);
}

/** sRGB (0–255) to CIELAB, D65. */
export function rgbToLab([r, g, b]: Rgb): Lab {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const x = (R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / 0.95047;
  const y = R * 0.2126729 + G * 0.7151522 + B * 0.072175;
  const z = (R * 0.0193339 + G * 0.119192 + B * 0.9503041) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  const [fx, fy, fz] = [f(x), f(y), f(z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** CIE76 colour difference between two sRGB colours. */
export function deltaE(a: Rgb, b: Rgb): number {
  const [l1, a1, b1] = rgbToLab(a);
  const [l2, a2, b2] = rgbToLab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

type Near = { token: string; distance: number };

/** True when the colour carries an alpha below 1 (`rgba(0,0,0,.5)`, `#0008`, `hsl(0 0% 0% / 40%)`). */
function translucent(value: string): boolean {
  const v = value.trim().toLowerCase();
  const hex = /^#(?:[0-9a-f]{3}([0-9a-f])|[0-9a-f]{6}([0-9a-f]{2}))$/.exec(v);
  if (hex) return (hex[1] ?? hex[2]) !== (hex[1] ? "f" : "ff");
  const alpha = /(?:,|\/)\s*([\d.]+)(%?)\s*\)$/.exec(v);
  if (!alpha || !/^(?:rgba?|hsla?)\(/.test(v)) return false;
  // `rgb(1, 2, 3)` has three parts and no alpha: only a fourth part (or a `/` part) is one.
  if (!v.includes("/") && v.split(",").length < 4) return false;
  const a = Number(alpha[1]) / (alpha[2] ? 100 : 1);
  return a < 1;
}

/** The closest colour token within {@link SNAP_DELTA_E}, ties to the first listed. */
function nearestColor(value: string, tokens: readonly ModeToken[]): Near | undefined {
  const rgb = parseColor(value);
  if (!rgb) return undefined;
  // A translucent value is not the same colour as an opaque token, however close its channels.
  if (translucent(value)) return undefined;
  let best: (Near & { t: ModeToken }) | undefined;
  for (const t of tokens) {
    const trgb = parseColor(t.value);
    if (!trgb) continue;
    const d = Math.round(deltaE(rgb, trgb) * 100) / 100;
    if (d <= SNAP_DELTA_E && (!best || d < best.distance || (d === best.distance && preferToken(t, best.t)))) best = { token: t.name, distance: d, t };
  }
  return best && { token: best.token, distance: best.distance };
}

/** The closest token of the value's scale within {@link SNAP_PX}. */
function nearestLength(kind: "spacing" | "font-size" | "radius", value: string, tokens: readonly ModeToken[]): Near | undefined {
  const n = toPx(value);
  if (!Number.isFinite(n)) return undefined;
  let best: (Near & { t: ModeToken }) | undefined;
  for (const t of tokens) {
    if (!LENGTH_FAMILY[kind].test(t.name.replace(/^--/, ""))) continue;
    const tp = toPx(t.value);
    if (!Number.isFinite(tp)) continue;
    const d = Math.abs(n - tp);
    if (d <= SNAP_PX && (!best || d < best.distance || (d === best.distance && preferToken(t, best.t)))) best = { token: t.name, distance: d, t };
  }
  return best && { token: best.token, distance: best.distance };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The property name each kind is written under, to tell `padding: 15px` from `font-size: 15px` on one line. */
const KIND_PROPERTY: Record<string, RegExp> = {
  color: /colou?r|fill|stroke|background|border|outline|shadow|caret|accent/i,
  spacing: /padding|margin|gap|inset|top|left|right|bottom|spacing/i,
  "font-size": /font-?size|fontSize/i,
  radius: /radius/i,
};

/** Each stand-alone occurrence of `value` on `line`: its start, and the property name written before it. */
function occurrences(line: string, value: string): Array<{ at: number; property: string }> {
  const re = new RegExp(`(^|[^\\w#.-])(${escapeRe(value)})(?![\\w.%-])`, "gi");
  const out: Array<{ at: number; property: string }> = [];
  for (const m of line.matchAll(re)) {
    const at = m.index + m[1]!.length;
    const before = /([A-Za-z-]+)["']?\s*:[^:;{}]*$/.exec(line.slice(0, at));
    out.push({ at, property: before?.[1] ?? "" });
  }
  return out;
}

/**
 * The token written where `value` stood: a bare number outside quotes (a unitless JSX length) becomes the string
 * `"var(--token)"` so the code still parses; anything else `var(--token)`.
 */
function replacementAt(line: string, at: number, value: string, token: string): string {
  const bare = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value.trim());
  const quoteCount = (line.slice(0, at).match(/["'`]/g) ?? []).length;
  return bare && quoteCount % 2 === 0 ? `"var(${token})"` : `var(${token})`;
}

/** The mode a rule's selector list puts its declarations in: each part's first compound (`.dark .card` → `.dark`). */
function selectorMode(header: string): string | undefined {
  const parts = header.split(",").map((p) => p.replace(/:global\(([^)]*)\)/g, "$1").trim());
  let mode: string | undefined;
  for (const part of parts) {
    const first = part.split(/\s*[>+~]\s*|\s+/)[0] ?? "";
    const place = first ? selectorTheme(first) : null;
    if (!place) return undefined;
    if (mode !== undefined && mode !== place) return undefined;
    mode = place;
  }
  return mode;
}

/**
 * For a CSS file: the mode at each offset's block, as a lookup. A block under a theme selector (`.dark .card`,
 * `[data-theme="dark"] .x`, `:root.dark .x`) or `@media (prefers-color-scheme: dark)` is that mode; nested blocks
 * keep their parent's unless they name one. Anything else is the base mode.
 */
export function cssModeAt(css: string): (offset: number) => string {
  const text = css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, (c) => c.replace(/[^\n]/g, " "));
  const spans: Array<{ open: number; close: number; mode: string }> = [];
  const stack: Array<{ open: number; mode: string }> = [];
  let headerFrom = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{") {
      const header = text.slice(headerFrom, i).trim();
      const parent = stack.at(-1)?.mode ?? BASE_MODE;
      let mode = parent;
      if (header.startsWith("@")) {
        const scheme = /prefers-color-scheme\s*:\s*(dark|light)/i.exec(header);
        if (/^@media\b/i.test(header) && scheme) mode = scheme[1]!.toLowerCase();
      } else {
        const m = selectorMode(header.replace(/^&/, ""));
        if (m) mode = m;
      }
      stack.push({ open: i, mode });
      headerFrom = i + 1;
    } else if (ch === "}") {
      const b = stack.pop();
      if (b && b.mode !== BASE_MODE) spans.push({ open: b.open, close: i, mode: b.mode });
      headerFrom = i + 1;
    } else if (ch === ";") headerFrom = i + 1;
  }
  // Innermost first: a nested span starts after, and ends before, the one around it.
  spans.sort((a, b) => b.open - a.open);
  return (offset) => spans.find((s) => s.open < offset && offset < s.close)?.mode ?? BASE_MODE;
}

export interface SnapOptions {
  /** The mode the draft is drawn in (`dark`); a CSS file's dark blocks are dark whatever this says. Default `base`. */
  mode?: string;
}

/**
 * Snap a draft take's off-token values onto the project's tokens. `files` is file → text (only `.ts`, `.tsx`, `.jsx`,
 * `.css` and the other files the design check reads are looked at); `tokens` is TK-1's token model (or a plain token
 * list). Every off-token value is either in `snapped` (and replaced in `files`) or in `left`. A value is matched
 * against the tokens' values in its own mode: a CSS dark block's against their dark values.
 */
export function snapDraftToTokens(files: Readonly<Record<string, string>>, tokens: SnapTokens, opts: SnapOptions = {}): DraftSnap {
  const baseMode = opts.mode ?? BASE_MODE;
  const modeCache = new Map<string, ModeToken[]>();
  const inMode = (mode: string) => {
    let list = modeCache.get(mode);
    if (!list) modeCache.set(mode, (list = tokensForMode(tokens, mode)));
    return list;
  };
  // The check pass's token list: every name (so `var(--alias)` is on-system) with its base value.
  const checkTokens = inMode(BASE_MODE).map((t) => ({ name: t.name, value: t.value }));
  const out: Record<string, string> = { ...files };
  const snapped: SnappedValue[] = [];
  const left: Finding[] = [];
  if (!checkTokens.length) {
    // Nothing to snap onto: every value the check finds is left.
    return { files: out, snapped, left: checkDiff({ before: {}, after: files, tokens: checkTokens }).filter((f) => VALUE_KINDS.has(f.kind)) };
  }
  for (const file of Object.keys(files).sort()) {
    const findings = checkDiff({ before: {}, after: { [file]: files[file]! }, tokens: checkTokens }).filter((f) => VALUE_KINDS.has(f.kind));
    if (!findings.length) continue;
    const lines = files[file]!.split("\n");
    const lineStart: number[] = [];
    for (let i = 0, at = 0; i < lines.length; at += lines[i]!.length + 1, i++) lineStart.push(at);
    const modeAt = file.endsWith(".css") ? cssModeAt(files[file]!) : undefined;
    // Edits per line, applied right to left once the line's findings are placed; each occurrence is used once.
    const edits = new Map<number, Array<{ at: number; len: number; text: string }>>();
    const used = new Map<number, Set<number>>();
    for (const f of findings) {
      const lineText = lines[f.line - 1] ?? "";
      const taken = used.get(f.line) ?? new Set<number>();
      used.set(f.line, taken);
      const free = occurrences(lineText, f.value).filter((o) => !taken.has(o.at));
      // The occurrence under this kind's property, else the first one left (findings carry a line, not a column).
      const spot = free.find((o) => KIND_PROPERTY[f.kind]?.test(o.property)) ?? free[0];
      if (spot) taken.add(spot.at);
      const mode = modeAt && spot ? modeAt((lineStart[f.line - 1] ?? 0) + spot.at) : BASE_MODE;
      const list = inMode(mode === BASE_MODE ? baseMode : mode);
      const near = f.kind === "color" ? nearestColor(f.value, list) : nearestLength(f.kind as "spacing" | "font-size" | "radius", f.value, list);
      if (!near || !spot) {
        left.push(f);
        continue;
      }
      edits.set(f.line, [...(edits.get(f.line) ?? []), { at: spot.at, len: f.value.length, text: replacementAt(lineText, spot.at, f.value, near.token) }]);
      snapped.push({ file: f.file, line: f.line, kind: f.kind, value: f.value, token: near.token, distance: near.distance });
    }
    for (const [line, list] of edits) {
      let text = lines[line - 1]!;
      for (const e of list.sort((x, y) => y.at - x.at)) text = text.slice(0, e.at) + e.text + text.slice(e.at + e.len);
      lines[line - 1] = text;
    }
    out[file] = lines.join("\n");
  }
  return { files: out, snapped, left };
}
