/**
 * How many History turns are mounted (#1178, V3-01 T-MO-08: no main-thread task over 50 ms while a surface opens).
 * Opening History on a long session (~130 turns is an afternoon) used to mount every card, and lay them all out, in the
 * Shift+H keydown task: 75-90 ms on a fit runner. Now the open mounts the first `FIRST_TURNS` (they fill the
 * slot on a 900 px window; a taller one gets the next chunk a frame later) and the rest follow `MORE_TURNS` a frame,
 * so no single task holds the whole list. Turns out of view also skip their layout (`content-visibility`, history.css).
 * The selected turn is always mounted, so focus, the scrub dot and arrow keys never point at a card that isn't there.
 */
export const FIRST_TURNS = 14;
export const MORE_TURNS = 24;

/** The number of turns to draw: the limit reached so far, never past the end, always through the selected turn. */
export function turnsToMount(total: number, limit: number, selected = -1): number {
  return Math.min(total, Math.max(limit, selected + 1));
}

/** The limit after one more frame. */
export function nextTurnLimit(limit: number): number {
  return limit + MORE_TURNS;
}
