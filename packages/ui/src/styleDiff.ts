/**
 * Per-property before → after for the selected element (#188). The overlay reports
 * computed styles (`STYLE_PROPERTIES`) for the selection in the main app (before)
 * and for the same element in each variant's preview (after); this turns the two
 * into the short list a designer reads on the board.
 */
import type { InspaStyles } from "./protocol.js";

export interface StyleChange {
  /** Property, e.g. `padding`, `background-color`, `border-radius`. */
  prop: string;
  before: string;
  after: string;
}

/** Four-sided properties shown as one line when all sides are set (CSS shorthand order). */
const GROUPS: Array<{ prop: string; parts: string[] }> = [
  { prop: "padding", parts: ["padding-top", "padding-right", "padding-bottom", "padding-left"] },
  { prop: "margin", parts: ["margin-top", "margin-right", "margin-bottom", "margin-left"] },
  {
    prop: "border-radius",
    parts: ["border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius"],
  },
];

/** `12px` for four equal sides, `8px 16px` when top/bottom and left/right pair up, else all four. */
export function shorthand(values: string[]): string {
  const [t, r, b, l] = values;
  if (t === r && r === b && b === l) return t ?? "";
  if (t === b && r === l) return `${t} ${r}`;
  return values.join(" ");
}

/** Collapse four-sided properties into their shorthand; other properties pass through. */
export function groupStyles(styles: InspaStyles): Record<string, string> {
  const out: Record<string, string> = {};
  const grouped = new Set<string>();
  for (const g of GROUPS) {
    if (g.parts.every((p) => typeof styles[p] === "string")) {
      out[g.prop] = shorthand(g.parts.map((p) => styles[p]!));
      g.parts.forEach((p) => grouped.add(p));
    }
  }
  for (const [k, v] of Object.entries(styles)) if (!grouped.has(k)) out[k] = v;
  return out;
}

const norm = (v: string | undefined) => (v ?? "").replace(/\s+/g, " ").trim();

/**
 * The properties whose value differs between `before` and `after`, in the order
 * the overlay reports them (size, spacing, colours, typography, radius, border).
 * A property missing on one side shows as `—`.
 */
export function styleChanges(before: InspaStyles | undefined, after: InspaStyles | undefined): StyleChange[] {
  if (!before || !after) return [];
  const a = groupStyles(before);
  const b = groupStyles(after);
  const order = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  const out: StyleChange[] = [];
  for (const prop of order) {
    if (norm(a[prop]) === norm(b[prop])) continue;
    out.push({ prop, before: norm(a[prop]) || "—", after: norm(b[prop]) || "—" });
  }
  return out;
}
