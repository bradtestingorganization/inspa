/**
 * How many History turns are mounted (#1178, V3-01 T-MO-08: no main-thread task over 50 ms while a surface opens).
 * Opening History on a long session (~130 turns is an afternoon) used to mount every card, and lay them all out, in the
 * Shift+H keydown task: 75-90 ms on a fit runner. Now the open mounts the first `FIRST_TURNS` and the rest follow
 * `MORE_TURNS` a frame, so no single task holds the whole list. #1447: a turn card is ~240-300 px tall (its change row
 * and Restore), so 3 fill the 687 px timeline of a 900 px window and 6 fill a 1440 px one; the 14 mounted before built
 * ~11 cards nobody could see in the open's own frame, which ran 50-70 ms on CI. Turns out of view also skip their layout (`content-visibility`, history.css).
 * #1711: 24 a frame still made single 60-95 ms tasks on CI runners; the later chunks also re-rendered every card mounted
 * before them, which TurnCard's memo now stops. 12 a frame keeps each chunk's render, style and layout well under 50 ms,
 * and the 130th turn still lands in ~11 frames.
 * The selected turn is always mounted, so focus, the scrub dot and arrow keys never point at a card that isn't there.
 */
export const FIRST_TURNS = 6;
export const MORE_TURNS = 12;

/** The number of turns to draw: the limit reached so far, never past the end, always through the selected turn. */
export function turnsToMount(total: number, limit: number, selected = -1): number {
  return Math.min(total, Math.max(limit, selected + 1));
}

/** The limit after one more frame. */
export function nextTurnLimit(limit: number): number {
  return limit + MORE_TURNS;
}
