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

/**
 * The arrange as a step: only the frames whose place changes. The layout keeps the canvas where it is: it starts at
 * the current frames' top-left corner, so the arrange does not throw them across the canvas.
 */
export function arrangeStep(frames: readonly Frame[], arrows: readonly Arrow[], opts: { everything?: boolean } = {}): ArrangeStep {
  const places = arrangeByFlow(
    frames.map((f) => ({
      id: f.id,
      route: f.route,
      x: f.x,
      y: f.y,
      w: f.w,
      h: f.h,
      ...(f.draft ? { draft: true } : {}),
    })),
    arrows.map((a) => ({ from: a.from, to: a.to })),
    opts,
  );
  const ox = frames.length ? Math.min(...frames.map((f) => f.x)) : 0;
  const oy = frames.length ? Math.min(...frames.map((f) => f.y)) : 0;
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
