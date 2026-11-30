/**
 * Arrange by flow as one canvas step (master doc › E05 Flow, FR-15): the frames' moves from `arrangeByFlow`, and the
 * moves that put them back, so the canvas can glide them there (320 ms, instant under reduced motion) and ⌘Z or the
 * toast's Undo takes the whole arrange back at once. Pure, so it is tested without a DOM.
 */
import type { Arrow, Frame } from "../doc.js";
import { arrangeByFlow } from "./arrange.js";

export interface FrameMove {
  id: string;
  x: number;
  y: number;
}

export interface ArrangeStep {
  /** Where each frame that changes place goes. */
  moves: FrameMove[];
  /** Where each of them was: the undo, one step for the whole arrange. */
  back: FrameMove[];
}

export interface ArrangeOpts {
  /** Rearrange everything: frames moved by hand move too. */
  everything?: boolean;
  /** The frames moved by hand since the last arrange: they stay put unless `everything`, and never set the origin. */
  moved?: ReadonlySet<string>;
}

/**
 * The arrange as a step: only the frames whose place changes. The layout keeps the canvas where it is: it starts at
 * the top-left corner of the frames it arranges (a frame moved by hand and left where it is does not pull the others
 * after it), so the arrange does not throw them across the canvas.
 */
export function arrangeStep(frames: readonly Frame[], arrows: readonly Arrow[], opts: ArrangeOpts = {}): ArrangeStep {
  const moved = opts.moved ?? new Set<string>();
  const places = arrangeByFlow(
    frames.map((f) => ({
      id: f.id,
      route: f.route,
      x: f.x,
      y: f.y,
      w: f.w,
      h: f.h,
      ...(f.draft ? { draft: true } : {}),
      ...(!opts.everything && moved.has(f.id) ? { moved: true } : {}),
    })),
    // A flow step has no kind; a link or redirect found in the code only places what no step reaches.
    arrows.map((a) => ({ from: a.from, to: a.to, ...(a.kind ? { found: true } : {}) })),
    { everything: !!opts.everything },
  );
  const arranged = frames.filter((f) => !moved.has(f.id));
  const from = arranged.length ? arranged : frames;
  const ox = from.length ? Math.min(...from.map((f) => f.x)) : 0;
  const oy = from.length ? Math.min(...from.map((f) => f.y)) : 0;
  const moves: FrameMove[] = [];
  const back: FrameMove[] = [];
  for (const f of frames) {
    const p = places.get(f.id);
    if (!p) continue;
    const x = Math.round(p.x + ox);
    const y = Math.round(p.y + oy);
    if (x === f.x && y === f.y) continue;
    moves.push({ id: f.id, x, y });
    back.push({ id: f.id, x: f.x, y: f.y });
  }
  return { moves, back };
}

/** Where every frame is once a step is applied: what the next arrange compares with to tell a frame moved by hand. */
export function placesAfter(frames: readonly Frame[], moves: readonly FrameMove[]): Map<string, { x: number; y: number }> {
  const to = new Map(moves.map((m) => [m.id, m]));
  return new Map(frames.map((f) => [f.id, { x: to.get(f.id)?.x ?? f.x, y: to.get(f.id)?.y ?? f.y }]));
}

/**
 * The frames moved by hand since the last arrange: the ones no longer where it left them. A frame the last arrange
 * never saw (added since) is not one of them, so the next arrange places it.
 */
export function movedByHand(frames: readonly Frame[], placed: ReadonlyMap<string, { x: number; y: number }> | null): Set<string> {
  const out = new Set<string>();
  if (!placed) return out;
  for (const f of frames) {
    const p = placed.get(f.id);
    if (p && (p.x !== f.x || p.y !== f.y)) out.add(f.id);
  }
  return out;
}
