/**
 * Hug / Fill / Fixed sizing (#422): how designers think about width and height
 * (Figma auto layout), mapped to the CSS that does it for the element's parent
 * layout. Pure: no React, no DOM. `Inspector.tsx` renders it; the changes go
 * into the shared pending list like any other Inspector change (one Apply, one
 * session step, undoable).
 *
 * The overlay sends the parent's layout and size alongside the computed style
 * (`parent-display`, `parent-flex-direction`, `parent-align-items`,
 * `parent-width` / `parent-height` = the parent's content box, `outer-width` /
 * `outer-height` = the element's border box plus margins, `authored-width` /
 * `authored-height` / `authored-flex-basis` = what the app's CSS sets, "" for nothing).
 */
import type { StyleChange } from "./protocol.js";

export type SizingAxis = "width" | "height";
export type SizingMode = "hug" | "fill" | "fixed";
export type ParentLayout = "flex-row" | "flex-column" | "grid" | "block";

export const SIZING_MODES: readonly SizingMode[] = ["hug", "fill", "fixed"];
export const SIZING_LABELS: Record<SizingMode, string> = { hug: "Hug", fill: "Fill", fixed: "Fixed" };

/** The parent's layout from its computed `display` and `flex-direction`. */
export function parentLayout(display: string | undefined, direction: string | undefined): ParentLayout {
  const d = (display ?? "").trim();
  if (/flex/.test(d)) return /column/.test(direction ?? "") ? "flex-column" : "flex-row";
  if (/grid/.test(d)) return "grid";
  return "block";
}

/** The parent layout of a computed-style record from the overlay. */
export function layoutOf(computed: Record<string, string> | null | undefined): ParentLayout {
  return parentLayout(computed?.["parent-display"], computed?.["parent-flex-direction"]);
}

/** Whether `axis` is the flex parent's main axis (null: the parent isn't flex). */
export function isMainAxis(axis: SizingAxis, layout: ParentLayout): boolean | null {
  if (layout === "flex-row") return axis === "width";
  if (layout === "flex-column") return axis === "height";
  return null;
}

const MIN: Record<SizingAxis, string> = { width: "min-width", height: "min-height" };

/**
 * Every property a sizing choice on `axis` may write, so switching modes (or
 * reverting) can drop the ones the new mode doesn't use.
 */
export function sizingProps(axis: SizingAxis, layout: ParentLayout): string[] {
  const main = isMainAxis(axis, layout);
  if (main === true) return [axis, "flex", MIN[axis]];
  if (main === false) return [axis, "align-self"];
  return [axis];
}

/** `flex: 1 1 0px` / `1 1 0%` / `1` → grow 1; `none`/`0 1 auto` → 0. NaN when it can't tell. */
function flexGrow(flex: string | undefined, grow: string | undefined): number {
  if (grow && grow.trim() !== "") return Number(grow);
  const f = (flex ?? "").trim();
  if (!f) return NaN;
  if (f === "none" || f === "auto" || f === "initial") return f === "auto" ? 1 : 0;
  const n = Number(f.split(/\s+/)[0]);
  return Number.isNaN(n) ? NaN : n;
}

const px = (v: string | undefined) => {
  const m = /^\s*(-?\d*\.?\d+)(px)?\s*$/.exec(v ?? "");
  return m ? Number(m[1]) : NaN;
};

const HUG_KEYWORDS = /^(auto|fit-content|max-content|min-content)$/;

/**
 * The current mode of `axis`, from the computed style (plus the parent facts the
 * overlay adds) and any pending sizing changes (which win).
 *
 * - Fill: a pending Fill; along a flex main axis `flex-grow > 0`; on a flex cross
 *   axis `align-self: stretch` (or `auto`/`normal` under a stretching parent)
 *   with the size filling the parent; in block/grid `100%` or the outer size
 *   matching the parent's content box.
 * - Hug: a keyword size (`auto`, `fit-content`, …), or no size in the app's CSS
 *   (`authored-<axis>` from the overlay, #1133).
 * - Fixed: anything else (a length).
 */
export function detectSizing(
  axis: SizingAxis,
  computed: Record<string, string> | null | undefined,
  pending: readonly Pick<StyleChange, "prop" | "value">[] = [],
): SizingMode {
  const c = computed ?? {};
  const layout = layoutOf(c);
  const main = isMainAxis(axis, layout);
  const get = (prop: string) => pending.find((p) => p.prop === prop)?.value ?? c[prop];
  const size = (get(axis) ?? "").trim();
  if (size === "100%") return "fill";
  const pendingSize = pending.some((p) => p.prop === axis);
  if (main === true) {
    const pendingFlex = pending.find((p) => p.prop === "flex")?.value;
    if (flexGrow(pendingFlex ?? c.flex, pendingFlex !== undefined ? undefined : c["flex-grow"]) > 0) return "fill";
  }
  if (main === false && pending.some((p) => p.prop === "align-self" && p.value.trim() === "stretch")) return "fill";
  if (main === false && !pendingSize) {
    const self = (get("align-self") ?? "").trim();
    const parentAlign = (c["parent-align-items"] ?? "").trim();
    const stretched = self === "stretch" || ((self === "auto" || self === "normal" || !self) && (parentAlign === "stretch" || parentAlign === "normal" || !parentAlign));
    if (stretched && fillsParent(axis, c)) return "fill";
  }
  if (main === null && !pendingSize && fillsParent(axis, c)) return "fill";
  if (HUG_KEYWORDS.test(size) || !size) return "hug";
  if (!pendingSize && authoredHug(axis, main === true, c)) return "hug";
  return "fixed";
}

/**
 * #1133: the computed `width`/`height` is always the px box, so it can't tell
 * Hug from Fixed. The overlay also sends what the CSS says (`authored-width`,
 * `authored-height`, `authored-flex-basis`; "" = nothing sets it): no size (or a
 * keyword) means the element sizes to its content, unless it sits on a flex
 * main axis with a length `flex-basis`. Absent (older overlay) = can't tell.
 */
function authoredHug(axis: SizingAxis, mainAxis: boolean, c: Record<string, string>): boolean {
  const authored = c[`authored-${axis}`];
  if (authored === undefined) return false;
  const a = authored.trim();
  if (a && !HUG_KEYWORDS.test(a)) return false;
  if (mainAxis) {
    const basis = (c["authored-flex-basis"] ?? "").trim();
    if (basis && !/^(auto|content|fit-content|max-content|min-content)$/.test(basis)) return false;
  }
  return true;
}

/** The element's outer size matches the parent's content box (±1px). */
function fillsParent(axis: SizingAxis, c: Record<string, string>): boolean {
  const outer = px(c[`outer-${axis}`]);
  const parent = px(c[`parent-${axis}`]);
  return !Number.isNaN(outer) && !Number.isNaN(parent) && parent > 0 && Math.abs(outer - parent) <= 1;
}

/**
 * The changes that put `axis` in `mode` for the parent layout. `fixed` is the
 * Fixed value (`var(--size-x)` or a length; required for `fixed`). `wasFill`
 * says the element currently fills along a flex main axis, so Hug/Fixed also
 * stop it growing (`flex: 0 0 auto`).
 *
 * - flex, main axis: Fill = `flex: 1 1 0` + `min-<axis>: 0`;
 * - flex, cross axis: Fill = `align-self: stretch` + `<axis>: auto` (a set size blocks stretch);
 * - block / grid: Fill = `<axis>: 100%`;
 * - Hug = `<axis>: fit-content`; Fixed = `<axis>: <value>`.
 */
export function sizingChanges(
  axis: SizingAxis,
  mode: SizingMode,
  layout: ParentLayout,
  opts: { fixed?: string; token?: string; wasFill?: boolean } = {},
): StyleChange[] {
  const main = isMainAxis(axis, layout);
  if (mode === "fill") {
    if (main === true) return [{ prop: "flex", value: "1 1 0" }, { prop: MIN[axis], value: "0" }];
    if (main === false) return [{ prop: "align-self", value: "stretch" }, { prop: axis, value: "auto" }];
    return [{ prop: axis, value: "100%" }];
  }
  const out: StyleChange[] = [];
  if (mode === "hug") out.push({ prop: axis, value: "fit-content" });
  else {
    const v = (opts.fixed ?? "").trim();
    if (!v) return [];
    out.push(opts.token ? { prop: axis, value: v, token: opts.token } : { prop: axis, value: v });
  }
  if (main === true && opts.wasFill) out.push({ prop: "flex", value: "0 0 auto" });
  return out;
}

/**
 * The full pending-list update for a sizing choice: every sizing prop of the
 * axis is either set (from `changes`) or, when pending but no longer used,
 * dropped (null), so switching Fill → Hug doesn't leave a stale `flex: 1 1 0`.
 * The axes never share a prop: in a flex parent `flex` belongs to the main axis
 * and `align-self` to the cross axis.
 */
export function sizingUpdate(
  axis: SizingAxis,
  layout: ParentLayout,
  changes: readonly StyleChange[],
  pending: readonly Pick<StyleChange, "prop">[],
): Array<[string, StyleChange | null]> {
  const out: Array<[string, StyleChange | null]> = [];
  for (const prop of sizingProps(axis, layout)) {
    const c = changes.find((x) => x.prop === prop);
    if (c) out.push([prop, c]);
    else if (pending.some((p) => p.prop === prop)) out.push([prop, null]);
  }
  return out;
}
