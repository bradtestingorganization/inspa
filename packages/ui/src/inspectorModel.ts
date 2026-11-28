/**
 * Style inspector logic (#189): which fields it shows, which design tokens each
 * field offers, token stepping and off-system marking (reusing the guardrail
 * engine). Its changes go into the shared pending-changes list (`design.ts`,
 * #190), whose `designPrompt` is what Apply sends to the agent.
 *
 * Pure: no React, no DOM. `Inspector.tsx` renders it.
 */
import { checkDiff, parseColor } from "@inspa/core/guardrails";
import type { InspectedProperty, StyleChange } from "./protocol.js";
import { tokenKind, tokenReference, type Token } from "./tokens.js";

export type FieldKind =
  | "spacing"
  | "size"
  | "color"
  | "radius"
  | "font-family"
  | "font-size"
  | "font-weight"
  | "line-height"
  | "letter-spacing"
  | "shadow"
  | "border"
  | "opacity"
  | "toggle"
  | "enum";

export type FieldGroup = "Layout" | "Type" | "Fill & border";

export interface FieldDef {
  prop: InspectedProperty;
  label: string;
  kind: FieldKind;
  group: FieldGroup;
  /** Choices for `enum` fields. */
  options?: readonly string[];
  /** Only shown when the element is a flex container. */
  flexOnly?: boolean;
  /** `enum` fields: render the choices as a segmented control (one button each) instead of a select. */
  segmented?: boolean;
  /** `toggle` fields (#404): the value written when the toggle is on (`display: none` for Hide). */
  on?: string;
  /** Width / Height (#422): shown as a Hug / Fill / Fixed control, the value field only for Fixed. */
  sizing?: "width" | "height";
}

export const FIELDS: readonly FieldDef[] = [
  { prop: "width", label: "Width", kind: "size", group: "Layout", sizing: "width" },
  { prop: "height", label: "Height", kind: "size", group: "Layout", sizing: "height" },
  { prop: "padding", label: "Padding", kind: "spacing", group: "Layout" },
  { prop: "margin", label: "Margin", kind: "spacing", group: "Layout" },
  { prop: "gap", label: "Gap", kind: "spacing", group: "Layout" },
  {
    prop: "flex-direction",
    label: "Direction",
    kind: "enum",
    group: "Layout",
    options: ["row", "column", "row-reverse", "column-reverse"],
    flexOnly: true,
  },
  {
    prop: "align-items",
    label: "Align",
    kind: "enum",
    group: "Layout",
    options: ["stretch", "flex-start", "center", "flex-end", "baseline"],
    flexOnly: true,
  },
  {
    prop: "justify-content",
    label: "Justify",
    kind: "enum",
    group: "Layout",
    options: ["flex-start", "center", "flex-end", "space-between", "space-around", "space-evenly"],
    flexOnly: true,
  },
  {
    prop: "overflow",
    label: "Overflow",
    kind: "enum",
    group: "Layout",
    options: ["visible", "hidden", "auto", "scroll"],
  },
  { prop: "display", label: "Hide", kind: "toggle", group: "Layout", on: "none" },
  { prop: "font-family", label: "Family", kind: "font-family", group: "Type" },
  { prop: "font-weight", label: "Weight", kind: "font-weight", group: "Type" },
  { prop: "font-size", label: "Size", kind: "font-size", group: "Type" },
  { prop: "line-height", label: "Line height", kind: "line-height", group: "Type" },
  { prop: "letter-spacing", label: "Letter spacing", kind: "letter-spacing", group: "Type" },
  {
    prop: "text-align",
    label: "Align",
    kind: "enum",
    group: "Type",
    options: ["left", "center", "right", "justify"],
    segmented: true,
  },
  { prop: "color", label: "Colour", kind: "color", group: "Type" },
  { prop: "background-color", label: "Background", kind: "color", group: "Fill & border" },
  { prop: "border", label: "Border", kind: "border", group: "Fill & border" },
  { prop: "border-radius", label: "Radius", kind: "radius", group: "Fill & border" },
  { prop: "box-shadow", label: "Shadow", kind: "shadow", group: "Fill & border" },
  { prop: "opacity", label: "Opacity", kind: "opacity", group: "Fill & border" },
];

export const GROUPS: readonly FieldGroup[] = ["Layout", "Type", "Fill & border"];

/** Field kinds whose tokens form an ordered scale the −/+ buttons step through. */
const STEPPED: ReadonlySet<FieldKind> = new Set([
  "spacing",
  "size",
  "radius",
  "font-size",
  "font-weight",
  "line-height",
  "letter-spacing",
  "opacity",
]);

export function isStepped(kind: FieldKind): boolean {
  return STEPPED.has(kind);
}

/** A plain number with an optional px unit (`12px`, `600`, `1.5`), else NaN. */
function numeric(value: string): number {
  const m = /^\s*(-?\d+(?:\.\d+)?)(px)?\s*$/i.exec(value);
  return m ? Number(m[1]) : NaN;
}

/** An opacity as a 0–1 number: `0.5`, `50%`; NaN otherwise. */
export function opacityNumber(value: string): number {
  const m = /^\s*(\d*\.?\d+)(%)?\s*$/.exec(value);
  if (!m) return NaN;
  return m[2] ? Number(m[1]) / 100 : Number(m[1]);
}

/** The number a scale is ordered by: opacity as 0–1, everything else as a plain/px number. */
function scaleNumber(kind: FieldKind, value: string): number {
  return kind === "opacity" ? opacityNumber(value) : numeric(value);
}

/** Font-family tokens: `--font-sans`, `--font-family-body`, `--typeface-x`; not `--font-size-*` / `--font-weight-*`. */
const FAMILY_TOKEN = /^--(?:font-family|typeface|font)(?:-|$)/i;
const NOT_FAMILY = /^--font-(?:size|weight|line|leading|letter|tracking|style|feature|variation)/i;

/**
 * Compare two `font-family` lists the way the browser sees them: case, quotes and
 * spaces don't matter (`"Geist", ui-sans-serif` = `Geist,ui-sans-serif`).
 */
export function sameFamily(a: string, b: string): boolean {
  const norm = (v: string) =>
    v
      .split(",")
      .map((f) => f.trim().replace(/^["']|["']$/g, "").toLowerCase())
      .filter(Boolean)
      .join(",");
  return !!norm(a) && norm(a) === norm(b);
}

/** A length in px: `12px`, `0.5`, or `0.02em` / `1.5` (× `fontSizePx`). NaN when it can't tell. */
function px(value: string, fontSizePx?: number, unitless: "em" | "px" = "px"): number {
  const m = /^\s*(-?\d*\.?\d+)(px|em|rem)?\s*$/i.exec(value);
  if (!m) return NaN;
  const n = Number(m[1]);
  const unit = (m[2] ?? (unitless === "em" ? "em" : "px")).toLowerCase();
  if (unit === "px") return n;
  if (unit === "rem") return n * 16;
  return fontSizePx === undefined ? NaN : n * fontSizePx;
}

/** tokensFor's answers by token list (perf: the Inspector, element bar and models ask on every render). */
const tokensForCache = new WeakMap<readonly Token[], Map<FieldKind, Token[]>>();

/** The project's tokens that fit a field kind; scales are sorted small → large. */
export function tokensFor(kind: FieldKind, tokens: readonly Token[]): Token[] {
  let byKind = tokensForCache.get(tokens);
  if (!byKind) tokensForCache.set(tokens, (byKind = new Map()));
  let list = byKind.get(kind);
  if (!list) byKind.set(kind, (list = tokensForUncached(kind, tokens)));
  // A copy: callers may sort or splice what they get.
  return list.slice();
}

function tokensForUncached(kind: FieldKind, tokens: readonly Token[]): Token[] {
  const byName = (re: RegExp) => tokens.filter((t) => re.test(t.name));
  let list: Token[];
  switch (kind) {
    case "spacing":
    case "size":
      list = tokens.filter((t) => tokenKind(t) === "spacing");
      break;
    case "radius":
      list = tokens.filter((t) => tokenKind(t) === "radius");
      break;
    case "color":
      return tokens.filter((t) => tokenKind(t) === "color");
    case "font-size":
      list = byName(/font-?size|(^|[-_.])text-(xs|sm|md|base|lg|xl|\dxl)/i);
      break;
    case "font-weight":
      list = byName(/weight/i);
      break;
    case "line-height":
      list = byName(/line-?height|leading/i);
      break;
    case "letter-spacing":
      return byName(/letter-?spacing|tracking/i)
        .filter((t) => !Number.isNaN(px(t.value, 16)))
        .sort((a, b) => px(a.value, 16) - px(b.value, 16));
    case "font-family":
      return tokens.filter((t) => FAMILY_TOKEN.test(t.name) && !NOT_FAMILY.test(t.name) && Number.isNaN(numeric(t.value)));
    case "shadow":
      return byName(/shadow|elevation/i);
    case "opacity":
      return byName(/opacity|alpha/i)
        .filter((t) => !Number.isNaN(opacityNumber(t.value)))
        .sort((a, b) => opacityNumber(a.value) - opacityNumber(b.value));
    default:
      return [];
  }
  return list.filter((t) => !Number.isNaN(numeric(t.value))).sort((a, b) => numeric(a.value) - numeric(b.value));
}

/** `--space-3` from `var(--space-3)` (or `var(--space-3, 12px)`), else undefined. */
export function tokenOf(value: string): string | undefined {
  return /^\s*var\(\s*(--[\w-]+)\s*(?:,[^)]*)?\)\s*$/.exec(value)?.[1];
}

function sameColor(a: string, b: string): boolean {
  const x = parseColor(a);
  const y = parseColor(b);
  return !!x && !!y && x[0] === y[0] && x[1] === y[1] && x[2] === y[2];
}

/** What a type token's computed value depends on: the element's computed font size (`16px`). */
export interface MatchContext {
  fontSize?: string;
  /** The CSS property the value is for: breaks ties between colour tokens with the same value (#442). */
  prop?: string;
}

/** Name hints per colour property: `--color-surface` over `--color-accent-contrast` for a background (#442). */
const COLOR_ROLE: Array<[RegExp, RegExp]> = [
  [/^background/, /surface|background|(^|-)bg($|-)|canvas|fill|page|panel/i],
  [/^border|^outline/, /border|line|divider|outline|stroke/i],
  [/^color$/, /ink|text|(^|-)fg($|-)|foreground|contrast|(^|-)on-/i],
];

/** Of several colour tokens with the same value, the one whose name fits `prop`, else the first. */
function pickColor(matches: Token[], prop: string | undefined): Token | undefined {
  if (matches.length < 2 || !prop) return matches[0];
  const hint = COLOR_ROLE.find(([p]) => p.test(prop))?.[1];
  return (hint && matches.find((t) => hint.test(t.name))) || matches[0];
}

/**
 * The token whose value equals a computed value (e.g. `12px` → `--space-3`), if any.
 * Type styles (#341): a family matches ignoring quotes/case; a unitless line height
 * (`1.5`) or an `em` letter spacing matches the px the browser computes for the
 * element's font size (`ctx.fontSize`).
 */
export function matchToken(kind: FieldKind, value: string, tokens: readonly Token[], ctx: MatchContext = {}): Token | undefined {
  const v = value.trim();
  if (!v) return undefined;
  const list = tokensFor(kind, tokens);
  if (kind === "color") return pickColor(list.filter((t) => sameColor(t.value, v)), ctx.prop);
  if (kind === "font-family") return list.find((t) => sameFamily(t.value, v));
  if (kind === "line-height" || kind === "letter-spacing") {
    const exact = list.find((t) => t.value.trim() === v);
    if (exact) return exact;
    const fs = ctx.fontSize ? numeric(ctx.fontSize) : undefined;
    const size = fs === undefined || Number.isNaN(fs) ? undefined : fs;
    const want = px(v, size, kind === "line-height" ? "em" : "px");
    if (Number.isNaN(want)) return undefined;
    return list.find((t) => Math.abs(px(t.value, size, kind === "line-height" ? "em" : "px") - want) < 0.01);
  }
  const n = scaleNumber(kind, v);
  if (!Number.isNaN(n)) return list.find((t) => Math.abs(scaleNumber(kind, t.value) - n) < 1e-6);
  return list.find((t) => t.value.trim() === v);
}

/**
 * The next token up (`dir = 1`) or down (`-1`) the field's scale from `current`
 * (a `var(--token)` or a raw value like `10px`). From a raw value between two
 * steps, goes to the nearest step in that direction. Undefined at the ends.
 */
export function stepToken(kind: FieldKind, current: string, tokens: readonly Token[], dir: 1 | -1): Token | undefined {
  const scale = tokensFor(kind, tokens);
  if (!scale.length) return undefined;
  const name = tokenOf(current);
  let idx = name ? scale.findIndex((t) => t.name === name) : -1;
  if (idx === -1) {
    const exact = matchToken(kind, current, scale);
    if (exact) idx = scale.indexOf(exact);
  }
  if (idx !== -1) {
    // Skip tokens of the same value (a project's --space-4 next to Tailwind's --spacing-4, #732).
    const here = scaleNumber(kind, scale[idx]!.value);
    let j = idx + dir;
    while (scale[j] && Math.abs(scaleNumber(kind, scale[j]!.value) - here) < 1e-6) j += dir;
    return scale[j];
  }
  const n = scaleNumber(kind, current);
  if (Number.isNaN(n)) return dir === 1 ? scale[0] : scale[scale.length - 1];
  return dir === 1
    ? scale.find((t) => scaleNumber(kind, t.value) > n)
    : [...scale].reverse().find((t) => scaleNumber(kind, t.value) < n);
}

/** Split a CSS value on top-level whitespace: `var(--a) 16px` → [`var(--a)`, `16px`]. */
export function valueParts(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value.trim()) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (cur) parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) parts.push(cur);
  return parts;
}

/**
 * The −/+ result for a field's value, or undefined when nothing can step.
 * A single value steps to the next token. A multi-value shorthand
 * (`padding: 8px 16px`) steps each part on its own, so `8px 16px` + →
 * `var(--space-3) var(--space-5)`: every side grows and the shape is kept.
 * A part already at the end of the scale stays as it is.
 */
export function stepValue(
  kind: FieldKind,
  current: string,
  tokens: readonly Token[],
  dir: 1 | -1,
): { value: string; token?: string } | undefined {
  if (kind === "opacity" && !tokensFor("opacity", tokens).length) return stepOpacity(current, dir);
  const parts = valueParts(current);
  if (parts.length <= 1) {
    const t = stepToken(kind, current, tokens, dir);
    return t ? { value: tokenReference(t.name), token: t.name } : undefined;
  }
  let changed = false;
  const stepped = parts.map((p) => {
    const t = stepToken(kind, p, tokens, dir);
    if (!t) return p;
    changed = true;
    return tokenReference(t.name);
  });
  return changed ? { value: stepped.join(" ") } : undefined;
}

/** Raw opacity steps when the repo has no opacity tokens: 0–100% in 5% steps. */
export const OPACITY_STEP = 0.05;

/**
 * −/+ on Opacity without tokens (#404): the next 5% step (`1` − → `0.95`), clamped
 * to 0–1. A value between steps goes to the nearest step in that direction.
 */
export function stepOpacity(current: string, dir: 1 | -1): { value: string } | undefined {
  const n = opacityNumber(current);
  const from = Number.isNaN(n) ? 1 : Math.min(1, Math.max(0, n));
  const pct = Math.round(from * 10000) / 100; // 2 decimals of a percent, to dodge float noise
  const stepPct = OPACITY_STEP * 100;
  const onStep = Math.abs(pct / stepPct - Math.round(pct / stepPct)) < 1e-6;
  const next = dir === 1 ? (onStep ? pct + stepPct : Math.ceil(pct / stepPct) * stepPct) : onStep ? pct - stepPct : Math.floor(pct / stepPct) * stepPct;
  const clamped = Math.min(100, Math.max(0, Math.round(next)));
  if (Math.abs(clamped - pct) < 1e-6) return undefined;
  return { value: String(clamped / 100) };
}

/** `0.45` → `45%`, for showing an opacity. Other values as they are. */
export function opacityPercent(value: string): string {
  const n = opacityNumber(value);
  return Number.isNaN(n) ? value : `${Math.round(n * 1000) / 10}%`;
}

/** Values that are never "off-system": keywords and zero. */
const KEYWORDS = /^(auto|none|normal|inherit|initial|unset|revert|transparent|currentcolor|0|0px|fit-content|min-content|max-content|100%)$/i;

export interface OffSystem {
  /** Nearest token to use instead, when there is one. */
  suggestion?: string;
}

/**
 * Null when `value` is on-system (a known token, a keyword, or an enum choice);
 * otherwise the value is off-system and the nearest token is suggested. The
 * guardrail engine (`checkDiff`, the same check every edit gets) suggests first;
 * the field's own scale fills in for kinds the engine doesn't cover (radius, type…).
 */
export function offSystem(field: FieldDef, value: string, tokens: readonly Token[]): OffSystem | null {
  const v = value.trim();
  if (!v || field.kind === "enum" || field.kind === "toggle" || KEYWORDS.test(v)) return null;
  // Fully opaque is the default, not a design choice.
  if (field.kind === "opacity" && opacityNumber(v) === 1) return null;
  const known = new Set(tokens.map((t) => t.name));
  const onSystem = (part: string) => {
    const ref = tokenOf(part);
    return KEYWORDS.test(part) || (!!ref && known.has(ref));
  };
  // A shorthand like `var(--space-2) var(--space-4)` is on-system when every part is.
  if (valueParts(v).every(onSystem)) return null;
  const findings = checkDiff({ before: {}, after: { "inspector.css": `.x { ${field.prop}: ${v}; }` }, tokens: [...tokens] });
  const fromEngine = findings.find((f) => f.suggestion)?.suggestion;
  if (fromEngine) return { suggestion: fromEngine };
  return nearest(field.kind, v, tokens);
}

function nearest(kind: FieldKind, value: string, tokens: readonly Token[]): OffSystem {
  const list = tokensFor(kind, tokens);
  if (kind === "color") {
    const rgb = parseColor(value);
    if (!rgb) return {};
    let best: Token | undefined;
    let dist = Infinity;
    for (const t of list) {
      const c = parseColor(t.value);
      if (!c) continue;
      const d = (c[0] - rgb[0]) ** 2 + (c[1] - rgb[1]) ** 2 + (c[2] - rgb[2]) ** 2;
      if (d < dist) [best, dist] = [t, d];
    }
    return best ? { suggestion: best.name } : {};
  }
  const n = scaleNumber(kind, value);
  if (Number.isNaN(n) || !list.length) return {};
  const best = list.reduce((a, b) => (Math.abs(scaleNumber(kind, b.value) - n) < Math.abs(scaleNumber(kind, a.value) - n) ? b : a));
  return { suggestion: best.name };
}

/** A change that sets `prop` to a token (`var(--name)`). */
export function tokenChange(prop: string, token: string): StyleChange {
  return { prop, value: tokenReference(token), token };
}

/**
 * A change from a typed value: `token` is filled in when it is `var(--known-token)`,
 * `offSystem` when the value isn't on the design system (so the agent is told).
 */
export function valueChange(field: FieldDef, value: string, tokens: readonly Token[]): StyleChange {
  const v = value.trim();
  const ref = tokenOf(v);
  if (ref && tokens.some((t) => t.name === ref)) return { prop: field.prop, value: v, token: ref };
  return offSystem(field, v, tokens) ? { prop: field.prop, value: v, offSystem: true } : { prop: field.prop, value: v };
}

/**
 * Hide (#404): whether the element is hidden, given its computed `display` and the
 * pending `display` change (which wins).
 */
export function isHiddenValue(current: string, change?: Pick<StyleChange, "value"> | null): boolean {
  return (change ? change.value : current).trim() === "none";
}

/**
 * The change a `toggle` field (Hide) makes when switched: on → `display: none`;
 * off → drop the pending hide, or, when the code already hides it, `display: revert`
 * (show it again with the display it would have without the hide). Null: no change.
 */
export function toggleChange(field: FieldDef, current: string, on: boolean): StyleChange | null {
  const value = field.on ?? "none";
  if (on) return current.trim() === value ? null : { prop: field.prop, value };
  return current.trim() === value ? { prop: field.prop, value: "revert" } : null;
}

/** One-line prompt for "3 options" seeded with the inspector's values. */
export function optionsPrompt(changes: readonly StyleChange[], n = 3): string {
  return `Start from ${changes.map((c) => `${c.prop}: ${c.value}`).join(", ")} and give me ${n} options`;
}
