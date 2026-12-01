/**
 * Dragging a Library card onto the canvas (master doc › E08 PN-5: "Drag onto a frame": writes the import and the
 * element). Frames are shielded, so the page can't take the drop: while a card is dragged, the canvas element hears
 * the drop, finds the live frame under the pointer, asks that frame for its boxes (`inspa:get-boxes`) and hit-tests
 * the point (overlay/hit.ts). Pure geometry here (the drop target, the insertion line, auto-pan); the ghost that
 * follows the pointer is libraryGhost.ts, the listeners are LibraryPanel's.
 */
import type { MarkBox } from "@inspa/protocol";
import type { Frame } from "../doc.js";
import { iframeOf } from "../layers/LayersPanel.js";
import { createBridge, frameOrigin } from "../overlay/bridge.js";
import { buildTree, hitTest, type BoxTree } from "../overlay/hit.js";

/** The data type a dragged card carries. */
export const CARD_MIME = "application/x-inspa-component";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DropSpot {
  frameId: string;
  /** Where to insert: the instance's call site when it is one, else its source. */
  site: string;
  where: "before" | "after" | "inside";
  /** The element, as the code names it. */
  name: string;
  /** The container the component lands in, in the frame's px. */
  container: Rect;
  /** A stack layout: the insertion bar across the stack, in the frame's px. */
  line: Rect | null;
  /** A free layout (or an empty container): the point it lands at, in the frame's px. */
  marker: { x: number; y: number } | null;
}

type Box = { x: number; y: number; width: number; height: number };

/** Before, after or inside, from where in the element's box the point is (`axis` "x" for a row of siblings). */
export function whereIn(box: Box | { y: number; height: number }, pos: number, axis: "x" | "y" = "y"): "before" | "after" | "inside" {
  const b = box as Box;
  const t = axis === "x" ? (pos - b.x) / Math.max(1, b.width) : (pos - b.y) / Math.max(1, b.height);
  return t < 0.25 ? "before" : t > 0.75 ? "after" : "inside";
}

/** How siblings are laid out: one under another, side by side, or overlapping or alone (a free layout). */
export function layoutOf(boxes: readonly Box[]): "col" | "row" | "free" {
  if (boxes.length < 2) return "free";
  let col = true;
  let row = true;
  for (let i = 1; i < boxes.length; i++) {
    const a = boxes[i - 1]!;
    const b = boxes[i]!;
    if (b.y < a.y + a.height - 1) col = false;
    if (b.x < a.x + a.width - 1) row = false;
  }
  return col ? "col" : row ? "row" : "free";
}

const BAR = 2;
/** The insertion bar at `edge` across `box`, along the stack's axis. */
function bar(box: Box, edge: number, axis: "x" | "y"): Rect {
  return axis === "y" ? { x: box.x, y: edge - BAR / 2, w: box.width, h: BAR } : { x: edge - BAR / 2, y: box.y, w: BAR, h: box.height };
}
const rectOf = (b: Box): Rect => ({ x: b.x, y: b.y, w: b.width, h: b.height });

/**
 * Where a drop at (x, y) lands, as the code can say it and as the canvas can draw it. Over the middle of an element
 * it goes inside: among its children in a stack the bar sits between them (so it is "before" the child the bar is
 * above, or "after" the last), with none or in a free layout the marker sits at the point. Over its top or bottom
 * quarter (left or right in a row) it lands beside the element, and the bar is that edge.
 */
export function spotFrom(tree: BoxTree, frameId: string, x: number, y: number): DropSpot | null {
  const hit = hitTest(tree, x, y, true);
  if (!hit) return null;
  const b = hit.box;
  const site = (m: MarkBox) => m.usage ?? m.src;
  const name = b.component || b.tag;
  const sibs = (hit.parent === null ? tree.roots : tree.nodes[hit.parent]!.children).map((i) => tree.nodes[i]!.box);
  const axis = layoutOf(sibs) === "row" ? "x" : "y";
  const where = whereIn(b, axis === "x" ? x : y, axis);
  if (where !== "inside") {
    const parent = hit.parent === null ? b : tree.nodes[hit.parent]!.box;
    const edge = where === "before" ? (axis === "x" ? b.x : b.y) : axis === "x" ? b.x + b.width : b.y + b.height;
    return { frameId, site: site(b), where, name, container: rectOf(parent), line: bar(b, edge, axis), marker: null };
  }
  const kids = hit.children.map((i) => tree.nodes[i]!.box);
  const kl = layoutOf(kids);
  if (kl !== "free") {
    const kaxis = kl === "row" ? "x" : "y";
    const p = kaxis === "x" ? x : y;
    const k = kids.findIndex((c) => p < (kaxis === "x" ? c.x + c.width / 2 : c.y + c.height / 2));
    const c = kids[k >= 0 ? k : kids.length - 1]!;
    const edge = k >= 0 ? (kaxis === "x" ? c.x : c.y) : kaxis === "x" ? c.x + c.width : c.y + c.height;
    return { frameId, site: site(c), where: k >= 0 ? "before" : "after", name, container: rectOf(b), line: bar(c, edge, kaxis), marker: null };
  }
  return { frameId, site: site(b), where: "inside", name, container: rectOf(b), line: null, marker: { x, y } };
}

/**
 * Auto-pan: px per second the content moves while the pointer is within `edge` px of the canvas's border; 0 farther
 * in, easing (squared) up to `max` at the border. Positive moves the content right or down (the pointer is at the
 * left or top edge, the camera goes toward it).
 */
export function autoPanVelocity(
  p: { x: number; y: number },
  r: { left: number; top: number; right: number; bottom: number },
  edge = 56,
  max = 800,
): { vx: number; vy: number } {
  const axis = (v: number, lo: number, hi: number) => {
    const into = v < lo + edge ? (lo + edge - v) / edge : v > hi - edge ? -(v - (hi - edge)) / edge : 0;
    const t = Math.min(1, Math.abs(into));
    return Math.sign(into) * t * t * max;
  };
  return { vx: axis(p.x, r.left, r.right), vy: axis(p.y, r.top, r.bottom) };
}

/** A point of the frame, as a screen point. */
export function toScreen(
  frame: { x: number; y: number },
  camera: { x: number; y: number; zoom: number },
  canvas: { left: number; top: number },
  px: number,
  py: number,
): { x: number; y: number } {
  return { x: canvas.left + camera.x + (frame.x + px) * camera.zoom, y: canvas.top + camera.y + (frame.y + py) * camera.zoom };
}

/** Where the ghost settles: the bar's middle, the marker, or the container's middle, in the frame's px. */
export function landingPoint(s: DropSpot): { x: number; y: number } {
  if (s.line) return { x: s.line.x + s.line.w / 2, y: s.line.y + s.line.h / 2 };
  if (s.marker) return s.marker;
  return { x: s.container.x + s.container.w / 2, y: s.container.y + s.container.h / 2 };
}

/** The live frame (not a draft) under a screen point, with the point in the frame's own px. */
export function frameAt(
  frames: readonly Frame[],
  camera: { x: number; y: number; zoom: number },
  canvas: { left: number; top: number },
  clientX: number,
  clientY: number,
): { frame: Frame; x: number; y: number } | null {
  const wx = (clientX - canvas.left - camera.x) / camera.zoom;
  const wy = (clientY - canvas.top - camera.y) / camera.zoom;
  for (let k = frames.length - 1; k >= 0; k--) {
    const f = frames[k]!;
    if (f.draft || !f.src || wx < f.x || wy < f.y || wx >= f.x + f.w || wy >= f.y + f.h) continue;
    return { frame: f, x: wx - f.x, y: wy - f.y };
  }
  return null;
}

/** The frame's element boxes as a tree (`inspa:get-boxes`), or null when the frame doesn't answer. */
export async function boxTreeOf(frame: Frame): Promise<BoxTree | null> {
  const origin = frame.src ? frameOrigin(frame.src, location.href) : null;
  if (!origin) return null;
  const bridge = createBridge(window, () => iframeOf(frame.id)?.contentWindow, origin);
  try {
    const m = await bridge.request({ type: "inspa:get-boxes" }, "inspa:boxes", 2000);
    return m ? buildTree(m.boxes as MarkBox[]) : null;
  } finally {
    bridge.close();
  }
}

/** The element a drop at (x, y) of `frame` lands on, or null when the frame doesn't answer or nothing is there. */
export async function spotIn(frame: Frame, x: number, y: number): Promise<DropSpot | null> {
  const tree = await boxTreeOf(frame);
  return tree ? spotFrom(tree, frame.id, x, y) : null;
}
