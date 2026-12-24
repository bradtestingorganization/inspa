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

/**
 * What a field holds: a token, a raw CSS value (with the nearest token when it is off-token), a CSS variable that is no
 * token the project lists (its name and computed value, V3-07 › Value resolution), or Mixed.
 */
export type FieldValue = { token: Token } | { raw: string; suggestion?: Token } | { variable: string; computed: string } | Mixed;

export const isMixed = (v: FieldValue): v is Mixed => v === MIXED;

/** The value's words as data: the token's own name (`--space-2`), the variable, the raw value, or "Mixed". */
export function fieldText(v: FieldValue): string {
  if (isMixed(v)) return "Mixed";
  if ("token" in v) return v.token.name;
  return "variable" in v ? `--${v.variable}` : v.raw;
}

/** A token's name as people read it (V3-07 › Value resolution): the design system's name, without the dashes. */
export const tokenLabel = (name: string) => name.replace(/^--/, "");

/** A colour token's name without its family: `--color-ink` is ink. */
export const shortName = (name: string) => tokenLabel(name).replace(/^colou?r-/, "");

/**
 * What the field shows (T-INS-01): the token's name without dashes (`space-2`), an unknown variable's name, the raw
 * value, or "Mixed". Never a `--` name and never `var(`.
 */
export function displayValue(v: FieldValue): string {
  if (isMixed(v)) return "Mixed";
  if ("token" in v) return tokenLabel(v.token.name);
  if ("variable" in v) return v.variable;
  return v.raw;
}

/** A value as the panel says it: a token without its family, a size without its px, a colour as hex, words for nothing set. */
export function valueText(v: FieldValue): string {
  if (!isMixed(v) && "token" in v) return shortName(v.token.name);
  if (isMixed(v) || !("raw" in v)) return displayValue(v);
  const raw = v.raw.trim();
  if (/^(none|transparent|rgba\(0, 0, 0, 0\))$/.test(raw)) return "None";
  if (/^(normal|auto)$/.test(raw)) return "Auto";
  return hexOf(raw) ?? raw.replace(/^(-?\d*\.?\d+)px$/, "$1");
}

/** A px size as the field's right-hand value: "8", "13.5". */
const pxText = (n: number) => String(Math.round(n * 100) / 100);

/**
 * The resolved value beside a token chip (V3-07 › Fields): its size in px ("8") or its colour as hex ("#fee2e2"); an
 * unknown variable's computed value. Null when there is nothing to add (a raw value already says itself; Mixed).
 */
export function resolvedText(v: FieldValue): string | null {
  if (isMixed(v) || "raw" in v) return null;
  const value = "token" in v ? v.token.value : v.computed;
  const px = "token" in v && v.token.px !== undefined ? v.token.px : parseLength(value);
  if (px !== null) return pxText(px);
  return hexOf(value) ?? (value.trim() || null);
}

/** The value in CSS (what the frame previews): the token's value, a variable's computed value, or the raw value; null for Mixed. */
export function cssValue(v: FieldValue): string | null {
  if (isMixed(v)) return null;
  if ("token" in v) return v.token.value;
  return "variable" in v ? v.computed : v.raw;
}

/** One CSS length in px: "13px" 13, "0.5rem" 8 (16 px to the rem), "0" 0; anything else null. */
export function parseLength(text: string, rem = 16): number | null {
  const m = /^\s*(-?\d*\.?\d+(?:e[-+]?\d+)?)\s*(px|rem|em)?\s*$/i.exec(text);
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
  return parseLength("variable" in v ? v.computed : v.raw);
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
 * 10 px or 1 px (`by`, for a field where 1 is a lot). A value with no size doesn't move.
 */
export function stepValue(v: FieldValue, tokens: readonly Token[], dir: 1 | -1, shift = false, by = 1): FieldValue {
  const scale = scaleOf(tokens);
  const px = pxOf(v);
  // The project's own token object, not the scale's sized copy.
  const own = (t: Token): FieldValue => ({ token: tokens.find((o) => o.name === t.name) ?? t });
  if (shift || !scale.length) {
    if (px === null) return v;
    return { raw: fmtPx(px + dir * by * (shift ? 10 : 1)) };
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
export function scrubValue(startPx: number, dx: number, shift = false, by = 1): FieldValue {
  const steps = Math.trunc(dx / 2);
  return { raw: fmtPx(startPx + steps * by * (shift ? 10 : 1)) };
}

/** The token a typed name completes to: the first whose name starts with it, then the first that contains it. */
export function completeToken(typed: string, tokens: readonly Token[]): Token | null {
  const q = typed.trim().toLowerCase();
  if (!q) return null;
  const names = (t: Token) => [t.name.toLowerCase(), tokenLabel(t.name).toLowerCase(), shortName(t.name).toLowerCase()];
  return tokens.find((t) => names(t).some((n) => n.startsWith(q))) ?? tokens.find((t) => names(t).some((n) => n.includes(q))) ?? null;
}

/** What typing `text` into a field means: a token by its exact name, or a raw value (a bare number is px). */
export function parseTyped(text: string, tokens: readonly Token[]): FieldValue | null {
  const t = text.trim();
  if (!t) return null;
  const token = tokens.find((k) => [k.name, tokenLabel(k.name), shortName(k.name)].some((n) => n.toLowerCase() === t.toLowerCase()));
  if (token) return { token };
  if (/^-?\d*\.?\d+$/.test(t)) return { raw: `${t}px` };
  return { raw: t };
}

/** IN-15 Several things: the value they share, or Mixed. Two values are the same when their CSS is. */
export function sharedValue(values: readonly FieldValue[]): FieldValue {
  if (!values.length) return MIXED;
  const first = values[0]!;
  const key = (v: FieldValue) => (isMixed(v) ? null : "token" in v ? `t:${v.token.name}` : "variable" in v ? `v:${v.variable}` : `r:${v.raw}`);
  const k = key(first);
  return k !== null && values.every((v) => key(v) === k) ? first : MIXED;
}

/** Whether two field values are the same edit. */
export function sameValue(a: FieldValue, b: FieldValue): boolean {
  return sharedValue([a, b]) !== MIXED || (isMixed(a) && isMixed(b));
}

/** `#rrggbb` (or `#rrggbbaa`) for an `rgb()`/`rgba()` or hex colour; null for anything else. */
export function hexOf(value: string): string | null {
  const t = value.trim().toLowerCase();
  if (/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(t)) return t;
  const m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(t);
  if (!m) return null;
  const h = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, "0");
  const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
  return `#${h(Number(m[1]))}${h(Number(m[2]))}${h(Number(m[3]))}${a < 1 ? h(Math.round(a * 255)) : ""}`;
}

const hexRgb = (h: string) => {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(h.trim());
  if (!m) return null;
  const x = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join("") : m[1]!;
  return `rgb(${parseInt(x.slice(0, 2), 16)}, ${parseInt(x.slice(2, 4), 16)}, ${parseInt(x.slice(4, 6), 16)})`;
};

/** A colour in the form `getComputedStyle` gives it (`rgb(r, g, b)`, `oklch(0.5 0.1 200)`), so a token's own spelling matches a computed value. */
export function normColour(v: string): string {
  const t = v.trim().toLowerCase();
  // Tailwind writes `oklch(21.6% 0.006 56.043)`; the browser answers `oklch(0.216 0.006 56.043)`.
  const ok = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?\s*(\/[^)]*)?\)$/.exec(t);
  if (ok) return `oklch(${+(Number(ok[1]) / (ok[2] ? 100 : 1)).toFixed(3)} ${Number(ok[3])} ${Number(ok[4])}${ok[5] ? ` ${ok[5].trim()}` : ""})`;
  return hexRgb(t) ?? t.replace(/\s+/g, " ").replace(/rgba\((\d+), (\d+), (\d+), 1\)/, "rgb($1, $2, $3)");
}

const rgbOf = (v: string): [number, number, number] | null => {
  const m = /^rgba?\((\d+), (\d+), (\d+)/.exec(normColour(v));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

/** How far apart two colours are (RGB distance); null when either isn't a colour. */
export function colourDistance(a: string, b: string): number | null {
  const x = rgbOf(a);
  const y = rgbOf(b);
  if (!x || !y) return null;
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

/** The token nearest a raw value: by size for a length, by colour for a colour. */
export function nearestTo(raw: string, tokens: readonly Token[]): Token | null {
  const px = parseLength(raw);
  if (px !== null) {
    const n = nearestToken(px, scaleOf(tokens));
    return n ? (tokens.find((t) => t.name === n.name) ?? n) : null;
  }
  let best: { t: Token; d: number } | null = null;
  for (const t of tokens) {
    const d = colourDistance(t.value, raw);
    if (d !== null && (!best || d < best.d)) best = { t, d };
  }
  return best?.t ?? null;
}

const VAR = /^var\(\s*--([\w-]+)\s*(?:,[^)]*)?\)$/i;

/**
 * T-INS-01 (master doc › V3-07 Inspector › Value resolution): a CSS value as a field value. `var(--x)` is the token
 * named x; a variable the project doesn't list keeps its name and `computed`; a value that is a token's value (by size,
 * or by colour) is that token; anything else is raw, with the nearest token as its suggestion when it is off-token.
 */
export function fieldValueFrom(value: string, tokens: readonly Token[], computed?: string): FieldValue {
  const v = value.trim();
  const m = VAR.exec(v);
  if (m) {
    const name = m[1]!;
    const token = tokens.find((t) => t.name === `--${name}` || t.name === name);
    return token ? { token } : { variable: name, computed: (computed ?? "").trim() };
  }
  const px = parseLength(v);
  const byValue =
    px !== null ? tokens.find((t) => (t.px ?? parseLength(t.value)) === px) : rgbOf(v) ? tokens.find((t) => normColour(t.value) === normColour(v)) : undefined;
  if (byValue) return { token: byValue };
  const raw: FieldValue = { raw: v };
  if (!isOffToken(raw, tokens)) return raw;
  const suggestion = nearestTo(v, tokens);
  return suggestion ? { raw: v, suggestion } : raw;
}

/** Scrub: one token step for every 12 px of drag (V3-07 › Scrub). */
export const SCRUB_STEP_PX = 12;

/**
 * A scrub from `start` (T-INS-04): `move(dx)` steps token to token along the field's scale, one per 12 px of drag;
 * with ⌥ (or no scale) it moves raw px, 1 px for every 2 px; `cancel()` gives back the start value (Esc).
 */
export function createScrub(start: FieldValue, tokens: readonly Token[], by = 1) {
  const scale = scaleOf(tokens);
  const step = (dx: number) => Math.trunc(dx / SCRUB_STEP_PX);
  return {
    step,
    move(dx: number, alt = false): FieldValue {
      if (alt || !scale.length) {
        const px = pxOf(start);
        return px === null ? start : scrubValue(px, dx, false, by);
      }
      const n = step(dx);
      let v = start;
      for (let i = 0; i < Math.abs(n); i++) v = stepValue(v, tokens, n > 0 ? 1 : -1);
      return v;
    },
    cancel: (): FieldValue => start,
  };
}
