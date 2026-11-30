/**
 * OV-7 resize handles, the pure part (master doc › E06 Overlay, "Direct edits you can feel"): which handle a corner
 * or edge is, the size a drag gives (in the frame's CSS px, so the zoom never changes the value), ⌥ from the centre,
 * Hug on an edge's double-click, and the live label ("W Hug → 160", "Width 160" in Simple). A resize only ever writes
 * size styles (`width`, `height`), never anything else ("Limited by Visual only").
 *
 * The drag delta mirrors `dragValue`'s resize branch in `@inspa/overlay/design` (the old shell's design mode): the
 * editor can't depend on `@inspa/overlay` without a platform-lane package change, and ⌥ from the centre is new here.
 * Hug is `<axis>: fit-content`, as the old inspector's sizing model writes it (`packages/ui/src/sizingModel.ts`).
 */

export type ResizeEdge = "n" | "e" | "s" | "w" | "ne" | "nw" | "se" | "sw";
export const RESIZE_EDGES: readonly ResizeEdge[] = ["nw", "ne", "se", "sw", "n", "e", "s", "w"];

/** The only properties a resize writes. */
export const SIZE_PROPS = ["width", "height"] as const;
export type SizeProp = (typeof SIZE_PROPS)[number];

/** What Hug writes on an axis. */
export const HUG = "fit-content";

export interface Size {
  width: number;
  height: number;
}

/** Whether a handle is a corner (both axes) or an edge (one). */
export const isCorner = (e: ResizeEdge) => e.length === 2;

/** The axes a handle changes: an east or west edge the width, north or south the height, a corner both. */
export function axesOf(edge: ResizeEdge): SizeProp[] {
  const out: SizeProp[] = [];
  if (edge.includes("e") || edge.includes("w")) out.push("width");
  if (edge.includes("n") || edge.includes("s")) out.push("height");
  return out;
}

/**
 * The size a drag of `edge` by (dx, dy) gives, in the frame's CSS px (screen px over the zoom). Dragging outward
 * grows it. With `centre` (⌥) the opposite side moves too, so the change doubles. Whole px, never below 0.
 */
export function resizeSize(edge: ResizeEdge, start: Size, dx: number, dy: number, centre = false): Partial<Size> {
  const k = centre ? 2 : 1;
  const pos = (v: number) => Math.max(0, Math.round(v));
  const out: Partial<Size> = {};
  if (edge.includes("e")) out.width = pos(start.width + dx * k);
  if (edge.includes("w")) out.width = pos(start.width - dx * k);
  if (edge.includes("s")) out.height = pos(start.height + dy * k);
  if (edge.includes("n")) out.height = pos(start.height - dy * k);
  return out;
}

/** One size write: the property, its new CSS value, and the value it had (the box's px, the style write's `from`). */
export interface SizeChange {
  prop: SizeProp;
  value: string;
  from: string;
}

/** The writes for a drag's end: a fixed px width and/or height, only for the axes that changed. */
export function resizeChanges(next: Partial<Size>, start: Size): SizeChange[] {
  const out: SizeChange[] = [];
  for (const prop of SIZE_PROPS) {
    const v = next[prop];
    if (v === undefined || v === Math.round(start[prop])) continue;
    out.push({ prop, value: `${v}px`, from: `${Math.round(start[prop])}px` });
  }
  return out;
}

/** An edge's double-click: back to Hug on its axis (a corner hugs both). */
export function hugChanges(edge: ResizeEdge, start: Size): SizeChange[] {
  return axesOf(edge).map((prop) => ({ prop, value: HUG, from: `${Math.round(start[prop])}px` }));
}

/** Whether an authored size (the overlay's `authored-width`) is Hug: none, or a content keyword. */
/** Elements whose size is set by their content even when they are inline (an image, a field, an embed). */
const REPLACED = /^(img|svg|video|canvas|iframe|input|textarea|select|picture|object|embed)$/i;

/**
 * OV-2 "handles only where the element can be resized": not when `display` is inline (unless the element is replaced:
 * an image or a field takes a width inline), contents or none. With no styles yet, it can (the handles stay).
 */
export function canResize(styles: Readonly<Record<string, string>> | undefined, tag = ""): boolean {
  const display = (styles?.display ?? "").trim();
  if (display === "contents" || display === "none") return false;
  return display !== "inline" || REPLACED.test(tag);
}

export function isHug(authored: string | undefined): boolean {
  const v = (authored ?? "").trim();
  return !v || /^(auto|fit-content|max-content|min-content)$/.test(v);
}

/**
 * The live label: "W Hug → 160" (or "W 120 → 160" when it was fixed), both axes on a corner ("W 120 → 160 · H Hug →
 * 48"). In Simple, plain words and the new value only ("Width 160").
 */
export function resizeLabel(next: Partial<Size>, start: Size, hug: Partial<Record<SizeProp, boolean>>, simple = false): string {
  const parts: string[] = [];
  for (const prop of SIZE_PROPS) {
    const v = next[prop];
    if (v === undefined) continue;
    if (simple) parts.push(`${prop === "width" ? "Width" : "Height"} ${v}`);
    else parts.push(`${prop === "width" ? "W" : "H"} ${hug[prop] ? "Hug" : Math.round(start[prop])} → ${v}`);
  }
  return parts.join(" · ");
}

/** A handle's hit area around a box on the screen: 9 px squares on the corners, 7 px strips along the edges. */
export interface HandleRect {
  edge: ResizeEdge;
  x: number;
  y: number;
  width: number;
  height: number;
}

export const CORNER = 9;
export const STRIP = 7;

export function handleRects(r: { x: number; y: number; width: number; height: number }): HandleRect[] {
  const c = CORNER / 2;
  const s = STRIP / 2;
  const right = r.x + r.width;
  const bottom = r.y + r.height;
  const along = (n: number) => Math.max(0, n - CORNER);
  return [
    { edge: "nw", x: r.x - c, y: r.y - c, width: CORNER, height: CORNER },
    { edge: "ne", x: right - c, y: r.y - c, width: CORNER, height: CORNER },
    { edge: "se", x: right - c, y: bottom - c, width: CORNER, height: CORNER },
    { edge: "sw", x: r.x - c, y: bottom - c, width: CORNER, height: CORNER },
    { edge: "n", x: r.x + c, y: r.y - s, width: along(r.width), height: STRIP },
    { edge: "e", x: right - s, y: r.y + c, width: STRIP, height: along(r.height) },
    { edge: "s", x: r.x + c, y: bottom - s, width: along(r.width), height: STRIP },
    { edge: "w", x: r.x - s, y: r.y + c, width: STRIP, height: along(r.height) },
  ];
}

/** The CSS cursor for a handle. */
export const cursorOf = (e: ResizeEdge) => `${e}-resize`;
