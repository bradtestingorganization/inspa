/**
 * SF-2 popover placement (master doc › E12 Surfaces): anchored to what opened it, 8 px away. The rule is here, free
 * of the DOM, so it is tested without a page; `Popover.tsx` measures and applies it.
 */
import type { Rect } from "./tips.js";

/** How far a popover sits from its opener. */
export const POP_GAP = 8;

/** Which edge of its opener a popover lines up with: `l` its left edge (the top-left islands), `r` its right (Share). */
export type PopSide = "l" | "r";

/**
 * Places a popover `gap` px below its opener, lined up with the opener's left or right edge, kept `margin` px inside
 * the window. When there is no room below and there is room above, it opens above instead. `origin` is the corner it
 * grows from (the opener's), for the scale-in.
 */
export function placePopover(
  anchor: Rect,
  size: { width: number; height: number },
  view: { width: number; height: number },
  side: PopSide = "l",
  gap = POP_GAP,
  margin = 8,
): { left: number; top: number; above: boolean; origin: string } {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
  const below = anchor.top + anchor.height + gap;
  const above = below + size.height > view.height - margin && anchor.top - gap - size.height >= margin;
  const top = above ? anchor.top - gap - size.height : below;
  const left = side === "l" ? anchor.left : anchor.left + anchor.width - size.width;
  return {
    left: clamp(left, margin, view.width - margin - size.width),
    top: clamp(top, margin, view.height - margin - size.height),
    above,
    origin: `${above ? "bottom" : "top"} ${side === "l" ? "left" : "right"}`,
  };
}

/** True when the opener has scrolled out of the window or is no longer drawn: its popover closes. */
export function anchorGone(anchor: Rect | null, view: { width: number; height: number }): boolean {
  if (!anchor || anchor.width === 0 || anchor.height === 0) return true;
  return anchor.top + anchor.height <= 0 || anchor.left + anchor.width <= 0 || anchor.top >= view.height || anchor.left >= view.width;
}
