/**
 * Where the composer capsule sits (master doc › V3-08 Composer, Anatomy › Capsule; MO-CM-18): centred in the free
 * canvas, between the left island's right edge (the rail, or the rail and its open panel) and the inspector's left edge,
 * 12 px off the bottom. Width 520, or 360 under 1280 px windows; it never overlaps either island (12 px clear), so in a
 * band narrower than that it narrows. Recomputed when either side opens or closes (V3-08 over E10's "opening a panel
 * doesn't move the pair": V3 boards win, #1089).
 *
 * All numbers are the editor host's CSS pixels. `left` and `right` are the composer wrap's insets from the host's edges:
 * the wrap spans the free canvas and centres the capsule in it.
 */
export interface Placement {
  /** The wrap's inset from the host's left edge: the left island's right edge. */
  left: number;
  /** The wrap's inset from the host's right edge: the inspector's width plus its 12 px margin (0 with none). */
  right: number;
  /** The capsule's width. */
  capsule: number;
  /** The capsule's centre, from the host's left edge. */
  centre: number;
}

/** V3-08: the capsule's width, and under 1280 px windows. */
export const CAPSULE = 520;
export const CAPSULE_NARROW = 360;
/** Windows narrower than this get the narrow capsule. */
export const NARROW_BELOW = 1280;
/** The card (focused) is this much wider than the capsule (520 → 580). */
export const CARD_EXTRA = 60;
/** Clear of either island. */
export const GAP = 12;

export function placeComposer(opts: {
  /** The host's width. */
  width: number;
  /** The left island's right edge (the rail column, or the rail and its open panel). */
  leftEdge: number;
  /** The inspector's left edge, or the host's width when it is closed. */
  rightEdge: number;
}): Placement {
  const { width, leftEdge, rightEdge } = opts;
  const free = Math.max(0, rightEdge - leftEdge);
  const wanted = width < NARROW_BELOW ? CAPSULE_NARROW : CAPSULE;
  const capsule = Math.max(0, Math.min(wanted, free - 2 * GAP));
  return { left: Math.round(leftEdge), right: Math.round(width - rightEdge), capsule, centre: (leftEdge + rightEdge) / 2 };
}
