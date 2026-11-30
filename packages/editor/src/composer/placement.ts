/**
 * Where the composer pair sits (master doc › E10 Composer, CM-1; E02 Geometry): centred on the canvas area between
 * the open panels, and never under other chrome. The navigator (SH-4) and, when open, the minimap (SH-5) sit at the
 * bottom right, in the composer's band. When the focused pair fits centred beside them, it stays centred on the canvas
 * area; when it would reach under them, the pair moves left just enough to end 12 px short of them (so it moves as
 * little as it can, and the runs pill anchored on it stays clear of the toasts at bottom left). Only when even that
 * doesn't fit does it take the free band left of them, where the input shrinks to 280 px first (CSS). The place doesn't depend on focus, so the input never jumps sideways
 * when it grows (E10: the input never moves under the pointer).
 *
 * All numbers are in the editor host's CSS pixels; `left` and `right` are the composer wrap's insets from the host's
 * edges (the wrap keeps its own 12 px padding, so its edge on an island leaves the 12 px gap between islands).
 */
export interface Placement {
  left: number;
  right: number;
}

/**
 * The pair at its widest, padding included: the folded tools island (46), the 8 px gap, the focused composer (the
 * 720 px input box in its 6 px capsule padding, 732) and the wrap's 2 × 12.
 */
export const FOCUSED_PAIR = 46 + 8 + 732 + 24;

export function placeComposer(opts: {
  /** The host's width. */
  width: number;
  /** The open rail panel's right edge (0 with none open). */
  panelLeft: number;
  /** The inspector's width from the host's right edge (0 when it is closed). */
  panelRight: number;
  /** The left edge of the bottom-right islands (navigator, minimap) when they're shown; null with none. */
  islandsLeft: number | null;
  /** The pair at its widest, padding included. */
  pairWidth?: number;
}): Placement {
  const { width, panelLeft, panelRight, islandsLeft, pairWidth = FOCUSED_PAIR } = opts;
  const areaRight = width - panelRight;
  // No islands, or they sit under the inspector, whose edge already bounds the pair.
  if (islandsLeft === null || islandsLeft >= areaRight) return { left: panelLeft, right: panelRight };
  const centre = (panelLeft + areaRight) / 2;
  // Moved left just enough for the focused pair to end 12 px short of the islands: the wrap is symmetric about it.
  const shifted = Math.min(centre, islandsLeft - pairWidth / 2);
  if (shifted - panelLeft >= pairWidth / 2) return { left: panelLeft, right: Math.round(width - (2 * shifted - panelLeft)) };
  // Too narrow even so: the free band left of the islands, still clear of the open panel, where the input shrinks.
  return { left: panelLeft, right: Math.max(panelRight, Math.round(width - islandsLeft)) };
}
