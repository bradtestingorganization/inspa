/**
 * IN-14 Token picker, its pure logic (master doc › E09 Inspector, #547): which of the field's tokens a search shows,
 * how they group, and what the keyboard moves through. TokenPicker.tsx draws it.
 *
 * - A search matches by name (`dang` finds `--color-danger`) and by value (`#b4`, `12px`), and by nearness: a length
 *   (`9`, `9px`) lists the sized tokens nearest it first, a colour (`#b42318`, `rgb(…)`) the nearest colours.
 * - Rows group by the token's collection and group (`Colour › Status`), else by the field's own kind, in first-seen
 *   order; each group keeps the project's order (nearness reorders).
 * - An off-token value (a raw value on a field that has tokens) gets "Suggested: nearest (value)" first.
 * - After the tokens: "Use a raw value…" (flagged by Checks) and "Propose a new token…" (disabled until drafts carry
 *   it, MODE-Drafts). ↑ ↓ move through the enabled rows; ↵ applies the highlighted one.
 */
import { normColour } from "./designModel.js";
import { isMixed, isOffToken, nearestToken, parseLength, pxOf, scaleOf, type FieldValue, type Token } from "./fieldModel.js";

export interface PickerGroup {
  name: string;
  tokens: Token[];
}

/** One row the keyboard can land on: a token, the raw value, or (disabled) Propose. */
export type PickerRow = { kind: "token"; token: Token; suggested?: boolean } | { kind: "raw"; value: string } | { kind: "propose" };

export interface PickerModel {
  /** The nearest token to an off-token value, shown first as "Suggested". */
  suggested: Token | null;
  groups: PickerGroup[];
  /** The raw value "Use a raw value…" applies: the search when it is a value, else the field's own raw value. */
  raw: string | null;
  /** Every row in order, for ↑ ↓ and ↵ (Propose is listed but never lands). */
  rows: PickerRow[];
}

const rgb = (v: string): [number, number, number] | null => {
  const m = /^rgba?\((\d+), (\d+), (\d+)/.exec(normColour(v));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

/** How far apart two colours are (RGB distance); null when either isn't a colour. */
export function colourDistance(a: string, b: string): number | null {
  const x = rgb(a);
  const y = rgb(b);
  if (!x || !y) return null;
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

/** A token's name as the search sees it: without the `--` and the collection prefix's dashes. */
const bare = (name: string) => name.replace(/^--/, "").toLowerCase();

/** The tokens a search shows: by name or value, then by nearness to a length or a colour. */
export function searchTokens(tokens: readonly Token[], query: string): Token[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...tokens];
  const px = parseLength(q);
  if (px !== null) {
    const sized = scaleOf(tokens);
    return [...sized].sort((a, b) => Math.abs(a.px! - px) - Math.abs(b.px! - px)).map((s) => tokens.find((t) => t.name === s.name) ?? s);
  }
  if (rgb(q)) {
    const near = tokens
      .map((t) => ({ t, d: colourDistance(t.value, q) }))
      .filter((x): x is { t: Token; d: number } => x.d !== null)
      .sort((a, b) => a.d - b.d);
    if (near.length) return near.map((x) => x.t);
  }
  const needle = q.replace(/^--/, "");
  return tokens.filter((t) => bare(t.name).includes(needle) || t.value.toLowerCase().includes(q));
}

/** The nearest token to a raw value: by size for lengths, by colour for colours. */
export function suggestFor(v: FieldValue, tokens: readonly Token[]): Token | null {
  // Only an off-token value gets one (zero, transparent and keywords don't: the field doesn't warn on them either).
  if (isMixed(v) || !("raw" in v) || !isOffToken(v, tokens)) return null;
  const px = pxOf(v);
  if (px !== null) {
    const n = nearestToken(px, scaleOf(tokens));
    return n ? (tokens.find((t) => t.name === n.name) ?? n) : null;
  }
  let best: { t: Token; d: number } | null = null;
  for (const t of tokens) {
    const d = colourDistance(t.value, v.raw);
    if (d !== null && (!best || d < best.d)) best = { t, d };
  }
  return best?.t ?? null;
}

/** The picker's rows for a field holding `value`, its tokens and the search. */
export function pickerModel(tokens: readonly Token[], value: FieldValue, query: string, fallbackGroup: string): PickerModel {
  const found = searchTokens(tokens, query);
  const suggested = query.trim() ? null : suggestFor(value, tokens);
  const groups: PickerGroup[] = [];
  for (const t of found) {
    const name = t.group ?? fallbackGroup;
    let g = groups.find((x) => x.name === name);
    if (!g) groups.push((g = { name, tokens: [] }));
    g.tokens.push(t);
  }
  const q = query.trim();
  const typedValue = q && (parseLength(q) !== null || rgb(q)) ? (/^-?\d*\.?\d+$/.test(q) ? `${q}px` : q) : null;
  const own = !isMixed(value) && "raw" in value && value.raw ? value.raw : null;
  const raw = typedValue ?? own;
  const rows: PickerRow[] = [
    ...(suggested ? [{ kind: "token" as const, token: suggested, suggested: true }] : []),
    ...groups.flatMap((g) => g.tokens.map((token) => ({ kind: "token" as const, token }))),
    ...(raw ? [{ kind: "raw" as const, value: raw }] : []),
    { kind: "propose" },
  ];
  return { suggested, groups, raw, rows };
}

/** Whether ↑ ↓ and ↵ can land on a row (Propose is disabled until drafts carry it). */
export const canLand = (r: PickerRow) => r.kind !== "propose";

/** ↑ (dir -1) or ↓ (dir 1) from row `at`, skipping disabled rows and holding at the ends. */
export function moveRow(rows: readonly PickerRow[], at: number, dir: 1 | -1): number {
  for (let i = at + dir; i >= 0 && i < rows.length; i += dir) if (canLand(rows[i]!)) return i;
  return at;
}

/** Where the highlight starts: the current token, else the first row it can land on. */
export function startRow(rows: readonly PickerRow[], value: FieldValue): number {
  if (!isMixed(value) && "token" in value) {
    const i = rows.findIndex((r) => r.kind === "token" && !r.suggested && r.token.name === value.token.name);
    if (i >= 0) return i;
  }
  const i = rows.findIndex(canLand);
  return i < 0 ? 0 : i;
}

/** What applying a row puts in the field. */
export function rowValue(r: PickerRow): FieldValue | null {
  if (r.kind === "token") return { token: r.token };
  if (r.kind === "raw") return { raw: r.value };
  return null;
}
