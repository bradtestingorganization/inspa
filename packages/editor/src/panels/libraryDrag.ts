/**
 * Dragging a Library card onto the canvas (master doc › E08 PN-5: "Drag onto a frame": writes the import and the
 * element). Frames are shielded, so the page can't take the drop: while a card is dragged, the canvas element hears
 * the drop, finds the live frame under the pointer, asks that frame for its boxes (`inspa:get-boxes`) and hit-tests
 * the point (overlay/hit.ts). Pure geometry here (the drop target, the insertion line, auto-pan); the ghost that
 * follows the pointer is libraryGhost.ts, the listeners are LibraryPanel's.
 */
import type { MarkBox } from "@inspa/protocol";
import { springs } from "@inspa/kit/motion";
import type { Frame } from "../doc.js";
import { iframeOf } from "../layers/frameTree.js";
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
  /** What the line is beside: "After Button". */
  beside?: string;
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

/** The line's words, when what it is beside has a name a person would know: a component on the page. */
const beside = (b: MarkBox, where: "before" | "after") =>
  b.usage && b.component ? { beside: `${where === "before" ? "Before" : "After"} ${b.component}` } : {};

/** What holds words or a picture, not other components: a drop on one lands beside it. */
const WHOLE = /^(button|input|textarea|select|label|img|picture|video|canvas|svg|hr|h[1-6]|p|span|code)$/;
export const isWhole = (tag: string): boolean => WHOLE.test(tag);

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
  let hit = hitTest(tree, x, y, true);
  if (!hit) return null;
  let whole = isWhole(hit.box.tag);
  // An icon in a button: beside the button.
  for (let up = hit.parent; up !== null; up = tree.nodes[up]!.parent) {
    if (!isWhole(tree.nodes[up]!.box.tag)) continue;
    hit = tree.nodes[up]!;
    whole = true;
  }
  const b = hit.box;
  const site = (m: MarkBox) => m.usage ?? m.src;
  const name = b.component || b.tag;
  const sibs = (hit.parent === null ? tree.roots : tree.nodes[hit.parent]!.children).map((i) => tree.nodes[i]!.box);
  const axis = layoutOf(sibs) === "row" ? "x" : "y";
  const at = whereIn(b, axis === "x" ? x : y, axis);
  const where = whole && at === "inside" ? ((axis === "x" ? x - b.x < b.width / 2 : y - b.y < b.height / 2) ? "before" : "after") : at;
  if (where !== "inside") {
    const parent = hit.parent === null ? b : tree.nodes[hit.parent]!.box;
    const edge = where === "before" ? (axis === "x" ? b.x : b.y) : axis === "x" ? b.x + b.width : b.y + b.height;
    return { frameId, site: site(b), where, name, container: rectOf(parent), line: bar(b, edge, axis), marker: null, ...beside(b, where) };
  }
  const kids = hit.children.map((i) => tree.nodes[i]!.box);
  const kl = layoutOf(kids);
  if (kl !== "free") {
    const kaxis = kl === "row" ? "x" : "y";
    const p = kaxis === "x" ? x : y;
    const k = kids.findIndex((c) => p < (kaxis === "x" ? c.x + c.width / 2 : c.y + c.height / 2));
    const c = kids[k >= 0 ? k : kids.length - 1]!;
    const edge = k >= 0 ? (kaxis === "x" ? c.x : c.y) : kaxis === "x" ? c.x + c.width : c.y + c.height;
    return {
      frameId,
      site: site(c),
      where: k >= 0 ? "before" : "after",
      name,
      container: rectOf(b),
      line: bar(c, edge, kaxis),
      marker: null,
      ...beside(c, k >= 0 ? "before" : "after"),
    };
  }
  return { frameId, site: site(b), where: "inside", name, container: rectOf(b), line: null, marker: { x, y } };
}

/** V3-06 › Anatomy, Library: a dragged card lifts as a ghost at this scale (MO-LS-9). */
export const LIFT = 1.04;
/** MO-LS-9: the ghost lifts once the pointer has moved this far from the press. */
export const DRAG_SLOP = 4;

type Point = { x: number; y: number };

/**
 * The card drag as a model (T-LS-03): pressed (no ghost yet), dragging (the ghost lifted at LIFT, at the pointer),
 * cancelled (it flies back to the card's rect) or dropped (the insert the code takes, or none off every slot).
 */
export type CardDrag =
  | { phase: "press"; from: Point; source: Rect }
  | { phase: "drag"; from: Point; source: Rect; at: Point; ghost: { scale: number } }
  | { phase: "cancel"; to: Rect }
  | { phase: "drop"; insert: { target: string; where: DropSpot["where"] } | null };

export function pressCard(source: Rect, from: Point): CardDrag {
  return { phase: "press", from, source };
}

/** The pointer moved: below DRAG_SLOP from the press nothing lifts; past it (and from then on) the ghost follows. */
export function moveCard(s: CardDrag, at: Point): CardDrag {
  if (s.phase === "drag") return { ...s, at };
  if (s.phase !== "press") return s;
  if (Math.hypot(at.x - s.from.x, at.y - s.from.y) < DRAG_SLOP) return s;
  return { phase: "drag", from: s.from, source: s.source, at, ghost: { scale: LIFT } };
}

/** Esc, or a drop off the canvas: the ghost goes back to where the card is. */
export function cancelCard(s: CardDrag): CardDrag {
  return s.phase === "press" || s.phase === "drag" ? { phase: "cancel", to: s.source } : s;
}

/** The drop: over a slot, that slot's insert path (its element's call site, and before, after or inside). */
export function dropCard(_s: CardDrag, spot: DropSpot | null): CardDrag {
  return { phase: "drop", insert: spot ? { target: spot.site, where: spot.where } : null };
}

/**
 * V3-06 › Keys, Library drag's keyboard path: the slots ↑ ↓ walk while placing. In the container written at `within`
 * (else the first element, in document order, with more than one child): before each child, then after the last; an
 * empty container is one slot inside it. Each slot is a DropSpot named after its container, with the bar to draw.
 */
export function slotsIn(tree: BoxTree, frameId: string, within: string | null): DropSpot[] {
  const site = (m: MarkBox) => m.usage ?? m.src;
  const at =
    (within ? tree.nodes.find((n) => n.box.src === within || n.box.usage === within) : undefined) ??
    tree.nodes.find((n) => n.children.length > 1) ??
    (tree.roots.length ? tree.nodes[tree.roots[0]!] : undefined);
  if (!at) return [];
  const b = at.box;
  const name = b.component || b.tag;
  const container = rectOf(b);
  const kids = at.children.map((i) => tree.nodes[i]!.box);
  if (!kids.length) return [{ frameId, site: site(b), where: "inside", name, container, line: null, marker: { x: b.x + b.width / 2, y: b.y + b.height / 2 } }];
  const axis = layoutOf(kids) === "row" ? "x" : "y";
  const out: DropSpot[] = kids.map((c) => ({
    frameId,
    site: site(c),
    where: "before" as const,
    name,
    container,
    line: bar(c, axis === "x" ? c.x : c.y, axis),
    marker: null,
  }));
  const last = kids[kids.length - 1]!;
  out.push({
    frameId,
    site: site(last),
    where: "after",
    name,
    container,
    line: bar(last, axis === "x" ? last.x + last.width : last.y + last.height, axis),
    marker: null,
  });
  return out;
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
/**
 * MO-LS-9: the ghost follows the pointer on the snap spring (a hint of lag): one step of a damped spring toward the
 * pointer, `dt` in seconds. Pure; under reduced motion the ghost follows exactly instead.
 */
export function followStep(
  at: { x: number; y: number; vx: number; vy: number },
  to: { x: number; y: number },
  dt: number,
  spring: { stiffness: number; damping: number } = springs.snap,
): { x: number; y: number; vx: number; vy: number } {
  // Small sub-steps keep the integration stable on a slow frame.
  let { x, y, vx, vy } = at;
  const n = Math.max(1, Math.ceil(dt / 0.008));
  const h = dt / n;
  for (let i = 0; i < n; i++) {
    vx += (spring.stiffness * (to.x - x) - spring.damping * vx) * h;
    vy += (spring.stiffness * (to.y - y) - spring.damping * vy) * h;
    x += vx * h;
    y += vy * h;
  }
  return { x, y, vx, vy };
}
