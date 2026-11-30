/**
 * IN-13 Field, its pure logic (master doc › E09 Inspector, #547): what a field shows and where a key, a scrub or a
 * typed name takes it. Pure, so it is unit tested without a DOM; Field.tsx draws it.
 *
 * - A field holds a token (`space-2`), a raw value (`13px`) or Mixed (several things selected that differ, IN-15).
 * - ↑ ↓ step token to token along the field's scale (its tokens by size); from a raw value, to the nearest token past
 *   it. With no scale, or with ⇧, they step the number: 1 px, or 10 px with ⇧.
 * - Dragging the label scrubs: 1 px for every 2 px of drag, 10 px a step with ⇧.
 * - A typed token name completes to the first token it starts (then the first it is in).
 * - A raw value on a field that has tokens is off-token (`.v-f--warn`), and the nearest token is its suggestion.
 */

/** A named design value as the project declares it (`/api/tokens`), with its size in px when it has one. */
export interface Token {
  name: string;
  /** Its CSS value, as declared ("0.5rem", "#dc2626"). */
  value: string;
  /** Its size in CSS px, for space, size, radius and type tokens; absent for colours. */
  px?: number;
  /** How many places use it, for the token picker (IN-14). */
  uses?: number;
  /** Its collection and group, "Space › Scale". */
  group?: string;
}

/** "Mixed": the selected things differ (IN-15). */
export const MIXED = Symbol("mixed");
export type Mixed = typeof MIXED;

/** What a field holds: a token, a raw CSS value, or Mixed. */
export type FieldValue = { token: Token } | { raw: string } | Mixed;

export const isMixed = (v: FieldValue): v is Mixed => v === MIXED;

/** The value's words in the field: the token's name, the raw value, or "Mixed". */
export function fieldText(v: FieldValue): string {
  if (isMixed(v)) return "Mixed";
  return "token" in v ? v.token.name : v.raw;
}

/** The value in CSS (what the frame previews): the token's value, or the raw value; null for Mixed. */
export function cssValue(v: FieldValue): string | null {
  if (isMixed(v)) return null;
  return "token" in v ? v.token.value : v.raw;
}

/** One CSS length in px: "13px" 13, "0.5rem" 8 (16 px to the rem), "0" 0; anything else null. */
export function parseLength(text: string, rem = 16): number | null {
  const m = /^\s*(-?\d*\.?\d+)\s*(px|rem|em)?\s*$/i.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const unit = (m[2] ?? "px").toLowerCase();
  return unit === "px" ? n : n * rem;
}

/** The value's size in px: the token's, or the raw value's; null for Mixed and for values with no size. */
export function pxOf(v: FieldValue): number | null {
  if (isMixed(v)) return null;
  if ("token" in v) return v.token.px ?? parseLength(v.token.value);
  return parseLength(v.raw);
}

/** The tokens that have a size, smallest first: what ↑ ↓ step along. */
export function scaleOf(tokens: readonly Token[]): Token[] {
  return tokens
    .map((t) => ({ t, px: t.px ?? parseLength(t.value) }))
    .filter((x): x is { t: Token; px: number } => x.px !== null)
    .sort((a, b) => a.px - b.px)
    .map((x) => ({ ...x.t, px: x.px }));
}

/** Values that say "nothing here" rather than pick a size or colour: no token stands for them, so they never warn. */
const NEUTRAL = /^(0(px|rem|em)?|transparent|none|auto|normal|inherit|initial|unset|currentcolor|rgba\(\s*0,\s*0,\s*0,\s*0\s*\))$/i;

/** A raw value on a field that has tokens is off-token: the field warns and the picker suggests the nearest. Zero,
 * transparent and keywords (none, auto, normal) are not: the board's sample reads "Y 0" with no warning. */
export function isOffToken(v: FieldValue, tokens: readonly Token[]): boolean {
  return !isMixed(v) && "raw" in v && tokens.length > 0 && !NEUTRAL.test(v.raw.trim()) && !tokens.some((t) => t.value === v.raw);
}

/** The token nearest a size (the smaller one on a tie). */
export function nearestToken(px: number, scale: readonly Token[]): Token | null {
  let best: Token | null = null;
  for (const t of scale) {
    if (t.px === undefined) continue;
    if (!best || Math.abs(t.px - px) < Math.abs(best.px! - px)) best = t;
  }
  return best;
}

const fmtPx = (n: number) => `${Math.round(n * 100) / 100}px`;

/**
 * ↑ (dir 1) or ↓ (dir -1). On a scale, the next token up or down (a raw value goes to the first token past it;
 * Mixed starts from the smallest or the largest), and the ends hold. With ⇧, or with no scale, the number moves by
 * 10 px or 1 px. A value with no size doesn't move.
 */
export function stepValue(v: FieldValue, tokens: readonly Token[], dir: 1 | -1, shift = false): FieldValue {
  const scale = scaleOf(tokens);
  const px = pxOf(v);
  // The project's own token object, not the scale's sized copy.
  const own = (t: Token): FieldValue => ({ token: tokens.find((o) => o.name === t.name) ?? t });
  if (shift || !scale.length) {
    if (px === null) return v;
    return { raw: fmtPx(px + dir * (shift ? 10 : 1)) };
  }
  if (px === null) return own(dir > 0 ? scale[0]! : scale[scale.length - 1]!);
  if (!isMixed(v) && "token" in v) {
    const i = scale.findIndex((t) => t.name === v.token.name);
    if (i >= 0) return own(scale[Math.min(scale.length - 1, Math.max(0, i + dir))]!);
  }
  const next = dir > 0 ? scale.find((t) => t.px! > px) : [...scale].reverse().find((t) => t.px! < px);
  return next ? own(next) : v;
}

/** Scrubbing: 1 px for every 2 px of drag (10 px a step with ⇧), from the size the drag started at. */
export function scrubValue(startPx: number, dx: number, shift = false): FieldValue {
  const steps = Math.trunc(dx / 2);
  return { raw: fmtPx(startPx + steps * (shift ? 10 : 1)) };
}

/** The token a typed name completes to: the first whose name starts with it, then the first that contains it. */
export function completeToken(typed: string, tokens: readonly Token[]): Token | null {
  const q = typed.trim().toLowerCase();
  if (!q) return null;
  return tokens.find((t) => t.name.toLowerCase().startsWith(q)) ?? tokens.find((t) => t.name.toLowerCase().includes(q)) ?? null;
}

/** What typing `text` into a field means: a token by its exact name, or a raw value (a bare number is px). */
export function parseTyped(text: string, tokens: readonly Token[]): FieldValue | null {
  const t = text.trim();
  if (!t) return null;
  const token = tokens.find((k) => k.name.toLowerCase() === t.toLowerCase());
  if (token) return { token };
  if (/^-?\d*\.?\d+$/.test(t)) return { raw: `${t}px` };
  return { raw: t };
}

/** IN-15 Several things: the value they share, or Mixed. Two values are the same when their CSS is. */
export function sharedValue(values: readonly FieldValue[]): FieldValue {
  if (!values.length) return MIXED;
  const first = values[0]!;
  const key = (v: FieldValue) => (isMixed(v) ? null : "token" in v ? `t:${v.token.name}` : `r:${v.raw}`);
  const k = key(first);
  return k !== null && values.every((v) => key(v) === k) ? first : MIXED;
}

/** Whether two field values are the same edit. */
export function sameValue(a: FieldValue, b: FieldValue): boolean {
  return sharedValue([a, b]) !== MIXED || (isMixed(a) && isMixed(b));
}
