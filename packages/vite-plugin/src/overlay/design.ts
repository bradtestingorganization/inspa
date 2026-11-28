/**
 * Design mode (#190): the pure geometry and snapping behind the canvas handles.
 *
 * - `handleLayout` places the handles around a selected element: resize
 *   corners and edges, a padding knob inside each side and a margin knob
 *   outside each side (Figma-style). `hitTest` finds the handle under a point.
 * - `dragValue` turns a pointer delta into a new px value for that handle.
 * - `snapSpacing` / `snapSize` snap a value to the design system's spacing
 *   scale (`--space-*`); Shift drops snapping and the value is marked
 *   off-system.
 * - `insertionIndex` / `reorderMove` drive drag-to-reorder among the siblings
 *   of a flex or grid parent.
 *
 * No DOM access here, so it is unit-tested directly; client.ts wires it up.
 */
import type { StyleChange } from "./protocol.js";

export type Side = "top" | "right" | "bottom" | "left";
export const SIDES: readonly Side[] = ["top", "right", "bottom", "left"];
export type Edge = "n" | "e" | "s" | "w" | "ne" | "nw" | "se" | "sw";
export type Handle = `resize-${Edge}` | `padding-${Side}` | `margin-${Side}`;

export interface Sides {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** A selected element's border box (viewport px) plus its padding and margin. */
export interface BoxModel {
  left: number;
  top: number;
  width: number;
  height: number;
  padding: Sides;
  margin: Sides;
}

export interface HandleRect {
  handle: Handle;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Square resize knob size (px). */
export const KNOB = 8;
/** Spacing knob: long side × short side (px). */
export const SPACING_KNOB: readonly [number, number] = [16, 6];
/** Spacing knobs sit at least this far from the border, so a side with 0 padding/margin can still be dragged. */
export const MIN_KNOB_INSET = 8;
/** Edge strips (resize along a whole side) are this thick, centred on the border. */
export const EDGE_STRIP = 6;
/** Extra px around every handle that still counts as a hit. */
export const HIT_SLOP = 3;

/**
 * Handles in hit-test priority order: corners, then padding knobs, then
 * margin knobs, then the edge strips (so the middle of an edge with little
 * padding grabs the padding knob, and the rest of the edge resizes).
 */
export function handleLayout(box: BoxModel): HandleRect[] {
  const { left: x, top: y, width: w, height: h } = box;
  const right = x + w;
  const bottom = y + h;
  const k = KNOB / 2;
  const out: HandleRect[] = [
    { handle: "resize-nw", left: x - k, top: y - k, width: KNOB, height: KNOB },
    { handle: "resize-ne", left: right - k, top: y - k, width: KNOB, height: KNOB },
    { handle: "resize-se", left: right - k, top: bottom - k, width: KNOB, height: KNOB },
    { handle: "resize-sw", left: x - k, top: bottom - k, width: KNOB, height: KNOB },
  ];
  const [long, short] = SPACING_KNOB;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const inset = (v: number) => Math.max(v / 2, MIN_KNOB_INSET);
  const knob = (handle: Handle, centerX: number, centerY: number, horizontal: boolean): HandleRect => ({
    handle,
    left: centerX - (horizontal ? long : short) / 2,
    top: centerY - (horizontal ? short : long) / 2,
    width: horizontal ? long : short,
    height: horizontal ? short : long,
  });
  const p = box.padding;
  out.push(
    knob("padding-top", cx, y + inset(p.top), true),
    knob("padding-right", right - inset(p.right), cy, false),
    knob("padding-bottom", cx, bottom - inset(p.bottom), true),
    knob("padding-left", x + inset(p.left), cy, false),
  );
  const m = box.margin;
  out.push(
    knob("margin-top", cx, y - inset(m.top), true),
    knob("margin-right", right + inset(m.right), cy, false),
    knob("margin-bottom", cx, bottom + inset(m.bottom), true),
    knob("margin-left", x - inset(m.left), cy, false),
  );
  const s = EDGE_STRIP / 2;
  out.push(
    { handle: "resize-n", left: x + k, top: y - s, width: Math.max(0, w - KNOB), height: EDGE_STRIP },
    { handle: "resize-e", left: right - s, top: y + k, width: EDGE_STRIP, height: Math.max(0, h - KNOB) },
    { handle: "resize-s", left: x + k, top: bottom - s, width: Math.max(0, w - KNOB), height: EDGE_STRIP },
    { handle: "resize-w", left: x - s, top: y + k, width: EDGE_STRIP, height: Math.max(0, h - KNOB) },
  );
  return out;
}

/** The first handle (in priority order) whose rect, grown by `slop`, contains the point. */
export function hitTest(layout: HandleRect[], x: number, y: number, slop = HIT_SLOP): Handle | null {
  for (const r of layout) {
    if (x >= r.left - slop && x <= r.left + r.width + slop && y >= r.top - slop && y <= r.top + r.height + slop) {
      return r.handle;
    }
  }
  return null;
}

/** CSS cursor for a handle. */
export function cursorFor(handle: Handle): string {
  if (handle.startsWith("resize-")) {
    const e = handle.slice(7) as Edge;
    return `${e}-resize`;
  }
  return handle.endsWith("left") || handle.endsWith("right") ? "ew-resize" : "ns-resize";
}

/** Starting values when a drag begins (px). */
export interface DragStart {
  width: number;
  height: number;
  padding: Sides;
  margin: Sides;
}

/**
 * The new raw px value(s) for dragging `handle` by (dx, dy). Padding grows
 * when dragged inward, margin when dragged outward, size when dragged outward.
 * Never negative. Corner resizes return both width and height.
 */
export function dragValue(handle: Handle, start: DragStart, dx: number, dy: number): { width?: number; height?: number; value?: number } {
  const pos = (v: number) => Math.max(0, v);
  if (handle.startsWith("resize-")) {
    const e = handle.slice(7);
    const out: { width?: number; height?: number } = {};
    if (e.includes("e")) out.width = pos(start.width + dx);
    if (e.includes("w")) out.width = pos(start.width - dx);
    if (e.includes("s")) out.height = pos(start.height + dy);
    if (e.includes("n")) out.height = pos(start.height - dy);
    return out;
  }
  const [kind, side] = handle.split("-") as ["padding" | "margin", Side];
  const startValue = start[kind][side];
  // Which way is "more": padding grows towards the inside, margin towards the outside.
  const inward = { top: dy, bottom: -dy, left: dx, right: -dx }[side];
  return { value: pos(startValue + (kind === "padding" ? inward : -inward)) };
}

/** One step of the spacing scale. */
export interface SpacingToken {
  name: string;
  px: number;
}

/** `16px` → 16, `1rem` → 16 (at `rootPx`), `0` → 0; anything else → null. */
export function parseLength(value: string, rootPx = 16): number | null {
  const v = value.trim();
  if (v === "0") return 0;
  const m = /^(-?\d*\.?\d+)(px|rem|em)$/.exec(v);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] === "px" ? n : n * rootPx;
}

/** The spacing scale from custom properties: `--space-*` with a length value, sorted by px, deduped by px. */
export function spacingScale(entries: Iterable<[string, string]>, rootPx = 16): SpacingToken[] {
  const byPx = new Map<number, SpacingToken>();
  for (const [name, value] of entries) {
    if (!/^--space-[\w-]+$/.test(name)) continue;
    const px = parseLength(value, rootPx);
    if (px === null || px < 0) continue;
    if (!byPx.has(px)) byPx.set(px, { name, px });
  }
  return [...byPx.values()].sort((a, b) => a.px - b.px);
}

/** A snapped value, ready to become a `StyleChange`. */
export interface Snapped {
  px: number;
  /** CSS value: `var(--space-4)`, `0`, or `13px`. */
  value: string;
  token?: string;
  offSystem: boolean;
}

/**
 * Snap a padding/margin to the nearest spacing token (or 0). With `free`
 * (Shift held) the value is rounded to whole px and kept; it is off-system
 * unless it happens to equal a token (then that token is used).
 */
export function snapSpacing(px: number, scale: SpacingToken[], free = false): Snapped {
  const rounded = Math.max(0, Math.round(px));
  if (free) {
    if (rounded === 0) return { px: 0, value: "0", offSystem: false };
    const exact = scale.find((t) => t.px === rounded);
    if (exact) return { px: rounded, value: `var(${exact.name})`, token: exact.name, offSystem: false };
    return { px: rounded, value: `${rounded}px`, offSystem: true };
  }
  let best: SpacingToken | null = null;
  let bestDist = Math.abs(px); // distance to 0
  for (const t of scale) {
    const d = Math.abs(px - t.px);
    if (d < bestDist) {
      best = t;
      bestDist = d;
    }
  }
  if (!best) {
    // No scale at all: whole px, and nothing to be on-system with.
    if (!scale.length && rounded !== 0) return { px: rounded, value: `${rounded}px`, offSystem: true };
    return { px: 0, value: "0", offSystem: false };
  }
  return { px: best.px, value: `var(${best.name})`, token: best.name, offSystem: false };
}

/** The scale's base step (smallest positive token), used as the grid for sizes. Default 4. */
export function baseStep(scale: SpacingToken[]): number {
  return scale.find((t) => t.px > 0)?.px ?? 4;
}

/**
 * Snap a width/height to the scale's base grid (e.g. multiples of 4px).
 * Sizes are plain px, not spacing tokens. With `free` the value is whole px
 * and off-system when it is off the grid.
 */
export function snapSize(px: number, scale: SpacingToken[], free = false): Snapped {
  const grid = baseStep(scale);
  if (free) {
    const r = Math.max(0, Math.round(px));
    return { px: r, value: `${r}px`, offSystem: r % grid !== 0 };
  }
  const r = Math.max(0, Math.round(px / grid) * grid);
  return { px: r, value: `${r}px`, offSystem: false };
}

/** `padding-left · --space-4 · 16px`, `width · 180px`, `padding-left · 13px · off-system`. */
export function changeLabel(prop: string, s: Snapped): string {
  return [prop, s.token, `${s.px}px`, s.offSystem ? "off-system" : undefined].filter(Boolean).join(" · ");
}

/** A `StyleChange` from a snapped value. */
export function toChange(prop: string, s: Snapped): StyleChange {
  return { prop, value: s.value, ...(s.token ? { token: s.token } : {}), ...(s.offSystem ? { offSystem: true } : {}) };
}

/**
 * The style changes for dragging `handle` to the raw values from `dragValue`.
 * `all` (Alt/Option) sets every side of the padding/margin at once (the
 * shorthand). `free` (Shift) drops snapping. Returns the changes plus the
 * label to show while dragging.
 */
export function changesFor(
  handle: Handle,
  raw: { width?: number; height?: number; value?: number },
  scale: SpacingToken[],
  mods: { all?: boolean; free?: boolean } = {},
): { changes: StyleChange[]; label: string } {
  if (handle.startsWith("resize-")) {
    const changes: StyleChange[] = [];
    const labels: string[] = [];
    for (const prop of ["width", "height"] as const) {
      const v = raw[prop];
      if (v === undefined) continue;
      const s = snapSize(v, scale, mods.free);
      changes.push(toChange(prop, s));
      labels.push(changeLabel(prop, s));
    }
    return { changes, label: labels.join("  ") };
  }
  const prop = mods.all ? handle.split("-")[0]! : handle;
  const s = snapSpacing(raw.value ?? 0, scale, mods.free);
  return { changes: [toChange(prop, s)], label: changeLabel(prop, s) };
}

/** How a flex/grid parent lays out its children, for reordering. Null = not reorderable. */
export type FlowAxis = "x" | "y" | "grid";

export function flowAxis(style: { display: string; flexDirection?: string }): FlowAxis | null {
  const d = style.display.trim();
  if (d === "flex" || d === "inline-flex") return (style.flexDirection ?? "row").startsWith("column") ? "y" : "x";
  if (d === "grid" || d === "inline-grid") return "grid";
  return null;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where a dragged element would land among `others` (its siblings, without
 * itself, in DOM order): the number of siblings that come before the point.
 * Along x or y it compares centres; in a grid it reads row by row.
 */
export function insertionIndex(others: Box[], point: { x: number; y: number }, axis: FlowAxis): number {
  let n = 0;
  for (const r of others) {
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    let before: boolean;
    if (axis === "x") before = cx < point.x;
    else if (axis === "y") before = cy < point.y;
    else {
      const rowAbove = r.y + r.height <= point.y;
      const sameRow = point.y >= r.y && point.y < r.y + r.height;
      before = rowAbove || (sameRow && cx < point.x);
    }
    if (before) n++;
  }
  return n;
}

/**
 * The move for dropping the element at `selfIndex` (among all siblings) at
 * insertion index `index` (among the others). Null when it lands where it
 * already is. `order[i]` is the new position of sibling `i`, for a CSS
 * `order` preview.
 */
export function reorderMove(
  count: number,
  selfIndex: number,
  index: number,
): { before?: number; after?: number; order: number[] } | null {
  if (count < 2 || selfIndex < 0 || selfIndex >= count) return null;
  const others = [...Array(count).keys()].filter((i) => i !== selfIndex);
  const at = Math.max(0, Math.min(index, others.length));
  if (at === selfIndex) return null;
  const next = [...others];
  next.splice(at, 0, selfIndex);
  const order: number[] = Array(count).fill(0);
  next.forEach((sibling, pos) => (order[sibling] = pos));
  return at < others.length ? { before: others[at]!, order } : { after: others[others.length - 1]!, order };
}
