/**
 * SF-3 popover placement (master doc › V3-11 Surfaces): anchored to what opened it, 8 px away, 12 px inside the
 * window. Places below, flips above, then sideways; the arrow points at the anchor's centre (±2 px).
 */
import type { Rect } from "./tips.js";

/** How far a popover sits from its opener. */
export const POP_GAP = 8;
/** Minimum inset inside the window edges (V3-11 SF-3). */
export const POP_MARGIN = 12;

/** Which edge of its opener a popover lines up with: `l` its left edge (top-left islands), `r` its right (Share). */
export type PopSide = "l" | "r";
export type ArrowEdge = "top" | "bottom" | "left" | "right";

export function placePopover(
  anchor: Rect,
  size: { width: number; height: number },
  view: { width: number; height: number },
  side: PopSide = "l",
  gap = POP_GAP,
  margin = POP_MARGIN,
): { left: number; top: number; above: boolean; sideways?: "left" | "right"; origin: string; arrow: { edge: ArrowEdge; offset: number } } {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
  const below = anchor.top + anchor.height + gap;
  const aboveRoom = anchor.top - gap - size.height >= margin;
  const belowFits = below + size.height <= view.height - margin;

  if (!belowFits && !aboveRoom) {
    // Flip sideways when neither below nor above fits vertically.
    const tryRight = anchor.left + anchor.width + gap;
    const tryLeft = anchor.left - gap - size.width;
    const sideways: "right" | "left" = tryRight + size.width <= view.width - margin || tryLeft < margin ? "right" : "left";
    const left = clamp(sideways === "right" ? tryRight : tryLeft, margin, view.width - margin - size.width);
    const top = clamp(anchor.top, margin, view.height - margin - size.height);
    const edge: ArrowEdge = sideways === "right" ? "left" : "right";
    const arrowOffset = clamp(anchor.top + anchor.height / 2 - top, 14, Math.max(14, size.height - 14));
    return {
      left,
      top,
      above: false,
      sideways,
      origin: `top ${sideways === "right" ? "left" : "right"}`,
      arrow: { edge, offset: arrowOffset },
    };
  }

  const above = !belowFits && aboveRoom;
  const top = clamp(above ? anchor.top - gap - size.height : below, margin, view.height - margin - size.height);
  const rawLeft = side === "l" ? anchor.left : anchor.left + anchor.width - size.width;
  const left = clamp(rawLeft, margin, view.width - margin - size.width);
  const edge: ArrowEdge = above ? "bottom" : "top";
  const arrowOffset = clamp(anchor.left + anchor.width / 2 - left, 14, Math.max(14, size.width - 14));
  return {
    left,
    top,
    above,
    origin: `${above ? "bottom" : "top"} ${side === "l" ? "left" : "right"}`,
    arrow: { edge, offset: arrowOffset },
  };
}

/** True when the opener has scrolled out of the window or is not drawn: its popover closes. */
export function anchorGone(anchor: Rect | null, view: { width: number; height: number }): boolean {
  if (!anchor || anchor.width === 0 || anchor.height === 0) return true;
  return anchor.top + anchor.height <= 0 || anchor.left + anchor.width <= 0 || anchor.top >= view.height || anchor.left >= view.width;
}
