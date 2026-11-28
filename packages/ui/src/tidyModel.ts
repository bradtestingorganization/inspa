/**
 * Tidy up (#492): even out the spacing between multi-selected siblings as one gap token
 * on their parent, the way Figma's "Tidy up" does, but in system-aligned code.
 *
 * Given 2+ selected siblings (their boxes, computed `margin`, the parent's computed
 * `display` / `flex-direction` as the overlay reports them, and which layer is their
 * parent), it measures the spacing between neighbours along the axis they are laid out
 * on, picks the spacing token nearest the median, and proposes:
 * - parent: `gap: var(--token)` (a grid parent gets `row-gap` / `column-gap` for that axis
 *   only, so its other axis keeps its spacing); a block parent also gets `display: flex`
 *   and the matching `flex-direction`;
 * - siblings: the margins between neighbours set to 0 (the outer margins of the first and
 *   last stay), as a `margin` shorthand like the Inspector writes.
 *
 * Pure: no React, no DOM. `TidyUp.tsx` renders it; App applies the changes as one step.
 */
import { collapseSides, expandSides, type Side, type Sides, SIDES } from "./boxSpacing.js";
import { tokenChange, tokensFor } from "./inspectorModel.js";
import { groupKey } from "./design.js";
import { layerPath } from "./layers.js";
import type { LayerNode, StyleChange } from "./protocol.js";
import type { Token } from "./tokens.js";

export interface TidyItem {
  /** Identifies the element (`groupKey`). */
  key: string;
  /** The element's box (viewport px). */
  rect: { x: number; y: number; width: number; height: number };
  /** Computed `margin` shorthand (`12px 0px 0px`). */
  margin: string;
  /** The parent's computed `display` / `flex-direction` (`parent-display` / `parent-flex-direction`). */
  parentDisplay?: string;
  parentDirection?: string;
  /** Which layer is the element's parent (a layers-tree node id); null when unknown. */
  parent: string | null;
}

export type TidyAxis = "column" | "row";
export type TidyParent = "flex" | "grid" | "block";

export interface TidyPlan {
  axis: TidyAxis;
  parent: TidyParent;
  /** Item keys in the order they sit along the axis. */
  order: string[];
  /** The spacing between each pair of neighbours, rounded px, in that order. */
  spacings: number[];
  /** Median of `spacings` (px). */
  median: number;
  /** The spacing token nearest the median (the default choice). */
  token: string;
  /** Every spacing token the designer can choose instead, small → large. */
  tokens: Token[];
}

/** Half a pixel of slack: subpixel layout can make touching boxes overlap by a hair. */
const SLACK = 0.5;

function stacked(rects: TidyItem["rect"][], axis: TidyAxis): boolean {
  const start = (r: TidyItem["rect"]) => (axis === "column" ? r.y : r.x);
  const size = (r: TidyItem["rect"]) => (axis === "column" ? r.height : r.width);
  const sorted = [...rects].sort((a, b) => start(a) - start(b));
  return sorted.every((r, i) => i === 0 || start(r) >= start(sorted[i - 1]!) + size(sorted[i - 1]!) - SLACK);
}

function parentKind(display: string | undefined): TidyParent {
  const d = (display ?? "").trim();
  if (/flex/.test(d)) return "flex";
  if (/grid/.test(d)) return "grid";
  return "block";
}

function pxOf(value: string): number {
  const m = /^\s*(-?\d*\.?\d+)px\s*$/.exec(value);
  return m ? Number(m[1]) : NaN;
}

/** The median of a non-empty list (the mean of the middle two for an even count). */
export function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** The spacing token whose px value is nearest `px` (the smaller one on a tie), or undefined. */
export function nearestSpacing(px: number, tokens: readonly Token[]): Token | undefined {
  const scale = tokensFor("spacing", tokens);
  return scale.reduce<Token | undefined>((best, t) => (!best || Math.abs(pxOf(t.value) - px) < Math.abs(pxOf(best.value) - px) ? t : best), undefined);
}

/**
 * The proposal for these siblings, or why they can't be tidied: fewer than 2, different
 * parents, not stacked along one axis (or not along the flex parent's direction), or no
 * spacing tokens in the project.
 */
export function tidyPlan(items: readonly TidyItem[], tokens: readonly Token[]): TidyPlan | { reason: string } {
  if (items.length < 2) return { reason: "Shift-click 2 or more siblings to tidy them up" };
  const parent = items[0]!.parent;
  if (!parent || items.some((i) => i.parent !== parent)) return { reason: "The selected elements don't share a parent" };
  const kind = parentKind(items[0]!.parentDisplay);
  const rects = items.map((i) => i.rect);
  let axis: TidyAxis;
  if (kind === "flex") {
    axis = /column/.test(items[0]!.parentDirection ?? "") ? "column" : "row";
    if (!stacked(rects, axis)) return { reason: "The selected elements aren't laid out in one row or column" };
  } else if (stacked(rects, "column")) axis = "column";
  else if (stacked(rects, "row")) axis = "row";
  else return { reason: "The selected elements aren't laid out in one row or column" };
  const scale = tokensFor("spacing", tokens);
  if (!scale.length) return { reason: "This project has no spacing tokens to use as the gap" };

  const start = (r: TidyItem["rect"]) => (axis === "column" ? r.y : r.x);
  const end = (r: TidyItem["rect"]) => (axis === "column" ? r.y + r.height : r.x + r.width);
  const sorted = [...items].sort((a, b) => start(a.rect) - start(b.rect));
  const spacings = sorted.slice(1).map((it, i) => Math.max(0, Math.round(start(it.rect) - end(sorted[i]!.rect))));
  const mid = median(spacings);
  return {
    axis,
    parent: kind,
    order: sorted.map((i) => i.key),
    spacings,
    median: mid,
    token: nearestSpacing(mid, tokens)!.name,
    tokens: scale,
  };
}

/** `12, 16, 10 px` */
export function spacingText(spacings: readonly number[]): string {
  return `${spacings.join(", ")} px`;
}

export interface TidyChanges {
  /** Changes on the shared parent. */
  parent: StyleChange[];
  /** Per sibling (by key), the new `margin`; siblings with nothing between them are left out. */
  items: Array<{ key: string; change: StyleChange }>;
}

/** Whether a margin side holds space to remove (a non-zero length; `auto` is left alone). */
function hasSpace(v: string): boolean {
  const m = /^(-?\d*\.?\d+)([a-z%]*)$/i.exec(v.trim());
  return !!m && Number(m[1]) !== 0;
}

/** The changes Tidy up writes for `plan` with the gap token `token` (a spacing token name). */
export function tidyChanges(plan: TidyPlan, items: readonly TidyItem[], token: string = plan.token): TidyChanges {
  const gapProp = plan.parent === "grid" ? (plan.axis === "column" ? "row-gap" : "column-gap") : "gap";
  const parent: StyleChange[] = [];
  if (plan.parent === "block") parent.push({ prop: "display", value: "flex" }, { prop: "flex-direction", value: plan.axis });
  parent.push(tokenChange(gapProp, token));

  const [before, after]: [Side, Side] = plan.axis === "column" ? ["top", "bottom"] : ["left", "right"];
  const byKey = new Map(items.map((i) => [i.key, i]));
  const out: TidyChanges["items"] = [];
  plan.order.forEach((key, i) => {
    const it = byKey.get(key);
    const sides = it ? expandSides(it.margin) : null;
    if (!sides) return;
    const next = [...sides] as Sides;
    if (i > 0 && hasSpace(next[SIDES.indexOf(before)]!)) next[SIDES.indexOf(before)] = "0px";
    if (i < plan.order.length - 1 && hasSpace(next[SIDES.indexOf(after)]!)) next[SIDES.indexOf(after)] = "0px";
    if (next.some((v, j) => v !== sides[j])) out.push({ key, change: { prop: "margin", value: collapseSides(next) } });
  });
  return { parent, items: out };
}

/** The first line of the edit, so History names the step. */
export function tidyLead(plan: TidyPlan, token: string, count: number): string {
  return `Tidy up: even out the spacing between ${count} siblings (${spacingText(plan.spacings)}) as one gap, var(${token}), on their parent, and remove the margins between them.`;
}

/**
 * The Tidy up inputs for a multi-selection: each element with its computed margin, its parent's
 * layout and its parent layer (from the layers tree, `nodeIds` in the same order as `selected`),
 * plus that parent layer when they all share it. Null while a computed style hasn't arrived.
 */
export function tidyItems(
  selected: ReadonlyArray<{ src: string; usage?: string; rect: TidyItem["rect"] }>,
  nodeIds: readonly string[],
  nodes: readonly LayerNode[] | null,
  computed: Readonly<Record<string, Record<string, string> | undefined>>,
): { items: TidyItem[]; parent: LayerNode | null } | null {
  const items: TidyItem[] = [];
  const parents: Array<LayerNode | null> = [];
  for (const [i, s] of selected.entries()) {
    const key = groupKey(s);
    const style = computed[key];
    if (!style) return null;
    const path = nodes && nodeIds.length === selected.length ? layerPath(nodes, nodeIds[i]!) : [];
    const parent = path.length >= 2 ? path[path.length - 2]! : null;
    parents.push(parent);
    items.push({
      key,
      rect: s.rect,
      margin: style.margin ?? "",
      ...(style["parent-display"] !== undefined ? { parentDisplay: style["parent-display"] } : {}),
      ...(style["parent-flex-direction"] !== undefined ? { parentDirection: style["parent-flex-direction"] } : {}),
      parent: parent?.id ?? null,
    });
  }
  const first = parents[0] ?? null;
  return { items, parent: first && parents.every((p) => p?.id === first.id) ? first : null };
}
