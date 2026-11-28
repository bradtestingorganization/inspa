/**
 * Box-model diagram logic (#311): the selection's margin, border and padding
 * per side, each labelled with its spacing token (or marked off-system), and
 * per-side edits that rewrite the `padding` / `margin` shorthand.
 *
 * Why the shorthand and not `padding-left` etc.: the Inspector's live preview
 * and its pending change for "Padding" are keyed on the shorthand, so a side
 * edit stays one pending change that the Padding field, the preview and Apply
 * all agree on. The other sides keep their values exactly as they were.
 *
 * Pure: no React, no DOM. `BoxModel.tsx` renders it (the file name differs from it
 * by more than case, for case-insensitive file systems, #279).
 */
import { FIELDS, matchToken, offSystem, stepToken, tokenChange, tokenOf, valueChange, valueParts, type FieldDef } from "./inspectorModel.js";
import type { StyleChange } from "./protocol.js";
import { tokenReference, type Token } from "./tokens.js";

export const SIDES = ["top", "right", "bottom", "left"] as const;
export type Side = (typeof SIDES)[number];
export type BoxProp = "padding" | "margin";
export type Sides = [string, string, string, string];

/**
 * A 1–4 value `padding`/`margin` shorthand expanded to [top, right, bottom, left]
 * (CSS rules: `a` → all, `a b` → vertical/horizontal, `a b c` → top/horizontal/bottom).
 * `var(...)` parts stay whole. Null for an empty value or more than 4 parts.
 */
export function expandSides(value: string): Sides | null {
  const p = valueParts(value);
  switch (p.length) {
    case 1:
      return [p[0]!, p[0]!, p[0]!, p[0]!];
    case 2:
      return [p[0]!, p[1]!, p[0]!, p[1]!];
    case 3:
      return [p[0]!, p[1]!, p[2]!, p[1]!];
    case 4:
      return [p[0]!, p[1]!, p[2]!, p[3]!];
    default:
      return null;
  }
}

/** The shortest shorthand for four sides (the inverse of `expandSides`). */
export function collapseSides([t, r, b, l]: Sides): string {
  if (t === r && r === b && b === l) return t;
  if (t === b && r === l) return `${t} ${r}`;
  if (r === l) return `${t} ${r} ${b}`;
  return `${t} ${r} ${b} ${l}`;
}

/** `value` with one side replaced, as a collapsed shorthand. Missing sides read as `0px`. */
export function setSide(value: string, side: Side, next: string): string {
  const sides = expandSides(value) ?? (["0px", "0px", "0px", "0px"] as Sides);
  const out = [...sides] as Sides;
  out[SIDES.indexOf(side)] = next.trim();
  return collapseSides(out);
}

function field(prop: BoxProp): FieldDef {
  return FIELDS.find((f) => f.prop === prop)!;
}

/** What one side of the diagram shows. */
export interface SideLabel {
  /** The raw side value (`8px`, `var(--space-2)`, `auto`). */
  value: string;
  /** The matching token's name (`--space-2`), if the value is or equals one. */
  token?: string;
  /** Short text for the diagram: the token without `--` (`space-2`), else the value (`10px`, `auto`). */
  text: string;
  /** Set when the value isn't on the design system; carries the nearest token, if any. */
  off?: { suggestion?: string };
}

/** The label for a side value: its token name, or the raw value with the off-system marker. */
export function sideLabel(prop: BoxProp, value: string, tokens: readonly Token[]): SideLabel {
  const v = value.trim();
  const ref = tokenOf(v);
  const known = ref && tokens.some((t) => t.name === ref) ? ref : undefined;
  const token = known ?? (ref ? undefined : matchToken("spacing", v, tokens)?.name);
  const text = token ? token.replace(/^--/, "") : px(v);
  if (token) return { value: v, token, text };
  const off = offSystem(field(prop), v, tokens);
  return off ? { value: v, text, off } : { value: v, text };
}

/** `8px` → `8`, `0px` → `0`; anything else as is. */
function px(v: string): string {
  const m = /^(-?\d+(?:\.\d+)?)px$/.exec(v);
  return m ? m[1]! : v || "—";
}

/**
 * The −/+ for one side: the next spacing token up or down from that side's
 * value (via `stepToken`, so raw values snap to the nearest step), as the new
 * collapsed shorthand. Undefined when that side can't step (end of the scale).
 */
export function stepSide(value: string, side: Side, tokens: readonly Token[], dir: 1 | -1): string | undefined {
  const sides = expandSides(value);
  if (!sides) return undefined;
  const t = stepToken("spacing", sides[SIDES.indexOf(side)]!, tokens, dir);
  return t ? setSide(value, side, tokenReference(t.name)) : undefined;
}

/**
 * The pending change for a new shorthand value: a token change when every side
 * is the same token, else a typed value (flagged off-system when any side is),
 * or null when it is back to the element's current value.
 */
export function boxChange(prop: BoxProp, next: string, current: string, tokens: readonly Token[]): StyleChange | null {
  if (next.trim() === current.trim()) return null;
  const ref = tokenOf(next);
  if (ref && tokens.some((t) => t.name === ref)) return tokenChange(prop, ref);
  const sides = expandSides(next);
  if (!sides) return valueChange(field(prop), next, tokens);
  // Off-system when any side is (the same per-side judgement the diagram shows),
  // so a raw `8px` that equals a token doesn't flag the whole shorthand.
  const off = sides.some((v) => sideLabel(prop, v, tokens).off);
  return off ? { prop, value: next.trim(), offSystem: true } : { prop, value: next.trim() };
}

export interface BoxModelView {
  margin: SideLabel[] | null;
  border: string[];
  padding: SideLabel[] | null;
  /** `120 × 32`, or empty when unknown. */
  content: string;
}

/** The first width in a `border` value (`1px solid red` → `1px`), else `0px`. */
export function borderWidth(border: string): string {
  const parts = valueParts(border);
  if (parts.some((p) => /^(none|hidden)$/i.test(p))) return "0px";
  return parts.find((p) => /^-?\d+(?:\.\d+)?(px|em|rem)?$/.test(p) || /^(thin|medium|thick)$/i.test(p)) ?? "0px";
}

/**
 * Everything the diagram shows for the selection: `values` are the effective
 * padding/margin (the pending change when there is one, else the computed one),
 * `computed` supplies border and size.
 */
export function boxModel(
  values: { padding: string; margin: string },
  computed: Record<string, string> | null,
  tokens: readonly Token[],
): BoxModelView {
  const label = (prop: BoxProp) => {
    const sides = expandSides(values[prop]);
    return sides ? sides.map((v) => sideLabel(prop, v, tokens)) : null;
  };
  const bw = px(borderWidth(computed?.border ?? ""));
  const w = computed?.width ? px(computed.width) : "";
  const h = computed?.height ? px(computed.height) : "";
  return {
    margin: label("margin"),
    border: [bw, bw, bw, bw],
    padding: label("padding"),
    content: w && h ? `${w} × ${h}` : w || h,
  };
}
