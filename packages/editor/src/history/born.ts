/**
 * A new turn is born at the top of the timeline (V3-10 MO-HI-9): which cards are new, and where the others were.
 * Pure, so the motion in HistoryPanel stays a thin layer over it.
 */

/** A rectangle as getBoundingClientRect gives it. */
export interface Rect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * The ids in `next` that `prev` did not have, counted from the top down to the first id `prev` already had: the turns a
 * Restore, an Undo or a landed run just added. Empty on the first render (`prev` null or empty), when nothing is new
 * at the top, or when `next` holds none of `prev` (a different list, not a new turn).
 */
export function bornAtTop(prev: readonly number[] | null, next: readonly number[]): number[] {
  if (!prev?.length) return [];
  const had = new Set(prev);
  const at = next.findIndex((id) => had.has(id));
  if (at <= 0) return [];
  return next.slice(0, at);
}

/**
 * Where a card that stayed was drawn before the list reflowed, for a FLIP: its rect now (in-flight transforms
 * included, so a second turn landing mid-move starts from where the card is) moved back up by how far its layout top
 * moved. Null when the card did not move.
 */
export function flipFrom(now: Rect, oldTop: number, newTop: number): Rect | null {
  const moved = newTop - oldTop;
  if (Math.abs(moved) < 0.5) return null;
  return { left: now.left, top: now.top - moved, width: now.width, height: now.height };
}

/**
 * Where to scroll the timeline when turns are born at the top: to 0 when the person's own Restore, Undo, ⌘Z or the
 * toast's Undo made them (`asked`) and the list is scrolled down, so the new card is in view; null otherwise. A run
 * that lands on its own never pulls the list away from the card someone is reading.
 */
export function followBorn(born: readonly number[], asked: boolean, scrollTop: number): 0 | null {
  return born.length > 0 && asked && scrollTop > 0 ? 0 : null;
}
