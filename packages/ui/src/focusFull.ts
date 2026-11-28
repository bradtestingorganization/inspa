/**
 * Full screen for the focused screen: its live frame fills all the space the editor leaves between its tools (from the
 * left panel to the right panel, under the frame header, above the dock), at 1:1, as a responsive viewport of that
 * size. The frame is the canvas's own (Canvas.tsx `hosting.full`), so it is only resized and the camera moved: it never
 * reloads. F toggles it (App.tsx, in place of F's Frame while focused) and Esc leaves it before it leaves focus. The
 * choice is kept for the session (Home.tsx), so focusing another screen keeps it.
 */
import type { Camera } from "./canvasModel.js";

/** The editor's clear area, relative to the canvas's own box. */
export interface FullBox {
  left: number;
  top: number;
  w: number;
  h: number;
}

/**
 * The camera and frame size that make a screen at `s` (its body's top left on the canvas) fill `box` exactly: zoom 1,
 * the body's top left on the box's, and the frame as big as the box (whole pixels, at least 1).
 */
export function fullScreenFit(box: FullBox, s: { x: number; y: number }): { camera: Camera; w: number; h: number } {
  const left = Math.round(box.left);
  const top = Math.round(box.top);
  const w = Math.max(1, Math.floor(box.w));
  const h = Math.max(1, Math.floor(box.h));
  return { camera: { zoom: 1, x: left - s.x, y: top - s.y }, w, h };
}

/** `area` (client coordinates) relative to the canvas's box `own`; null when either is missing or empty. */
export function fullBoxIn(area: DOMRect | null | undefined, own: DOMRect | null | undefined): FullBox | null {
  if (!area || !own || area.width <= 0 || area.height <= 0) return null;
  return { left: area.left - own.left, top: area.top - own.top, w: area.width, h: area.height };
}

/** Two boxes the same to the pixel (re-fitting on every sub-pixel layout change would only churn). */
export function sameBox(a: FullBox | null, b: FullBox | null): boolean {
  if (!a || !b) return a === b;
  return Math.round(a.left) === Math.round(b.left) && Math.round(a.top) === Math.round(b.top) && Math.floor(a.w) === Math.floor(b.w) && Math.floor(a.h) === Math.floor(b.h);
}

const KEY = "inspa.focus.full";

/** Full screen as chosen earlier this session (off when storage can't be read). */
export function readFullScreen(): boolean {
  try {
    return globalThis.sessionStorage?.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

/** Keep the choice for the session (best effort: a blocked storage just forgets it). */
export function writeFullScreen(on: boolean): void {
  try {
    if (on) globalThis.sessionStorage?.setItem(KEY, "1");
    else globalThis.sessionStorage?.removeItem(KEY);
  } catch {
    // Storage blocked: the choice lasts as long as the page.
  }
}
