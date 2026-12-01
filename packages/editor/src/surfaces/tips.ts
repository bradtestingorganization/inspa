/**
 * SF-5 tooltips (master doc › Canvas screens › V3-11 Surfaces, which replaces E12's): name plus key, a 300 ms rest
 * for the first one, then instant (the same element gliding) within 600 ms of one hiding, and at once on keyboard
 * focus; placed away from the pointer's path. The timing and the placement are here, free of the DOM, so they are
 * tested without a page (tips.test.ts, T-SF-04).
 */

/** How long the pointer rests on a control before its tooltip shows (V3-11 SF-5). */
export const TIP_DELAY = 300;
/** After a tooltip hides, the next one within this window shows at once and the same element glides to it. */
export const TIP_WARM = 600;

/** The delay before showing a tooltip: none on keyboard focus or while warm (another one hid a moment ago), else TIP_DELAY. */
export function tipDelay(now: number, lastHidAt: number | null, keyboard = false): number {
  if (keyboard) return 0;
  return lastHidAt !== null && now - lastHidAt <= TIP_WARM ? 0 : TIP_DELAY;
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type TipSide = "below" | "above" | "right";

/** Where a control asks its tooltip to go; anything else is decided by where the control sits. */
export function parseSide(value: string | null | undefined): TipSide | null {
  return value === "below" || value === "above" || value === "right" ? value : null;
}

/**
 * Places a tooltip `gap` px off its control, on the side the pointer is not coming from: below a control in the top
 * half of the window (the top islands), above one in the bottom half (the composer, the rail's end), to the right of a
 * control that asks for it (a vertical rail). Kept `margin` px inside the window.
 */
export function placeTip(
  anchor: Rect,
  tip: { width: number; height: number },
  view: { width: number; height: number },
  side: TipSide | null = null,
  gap = 8,
  margin = 8,
): { left: number; top: number; side: TipSide } {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
  const s: TipSide = side ?? (anchor.top + anchor.height / 2 < view.height / 2 ? "below" : "above");
  if (s === "right") {
    return {
      side: s,
      left: clamp(anchor.left + anchor.width + gap, margin, view.width - margin - tip.width),
      top: clamp(anchor.top + (anchor.height - tip.height) / 2, margin, view.height - margin - tip.height),
    };
  }
  const left = clamp(anchor.left + (anchor.width - tip.width) / 2, margin, view.width - margin - tip.width);
  const top = s === "below" ? anchor.top + anchor.height + gap : anchor.top - gap - tip.height;
  return { side: s, left, top: clamp(top, margin, view.height - margin - tip.height) };
}

/** The props that give a control its tooltip: its name, and its key when it has one. */
export function tip(name: string, key?: string, side?: TipSide): Record<string, string> {
  return { "data-tip": name, ...(key ? { "data-tip-key": key } : {}), ...(side ? { "data-tip-side": side } : {}) };
}
