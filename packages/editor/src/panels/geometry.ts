/**
 * Where the rail sits and where the camera goes from it (master doc › E02 Inventory, Geometry; E08 PN-2, PN-3), pure
 * so it can be tested without a DOM:
 *
 * - The side island is 12 px from the left and 64 px from the top: the 44 px rail, and with a panel open a 1 px
 *   hairline and the panel beside it (V3-06 › Anatomy).
 * - A row's click flies the camera to its frame: the frame centred in the canvas left clear of the panel, at the
 *   zoom you're at unless it doesn't fit there, when the camera zooms out until it does.
 * - A row's double-click focuses the frame, as F does (SH-2): the frame fitted at most at 100%.
 * - "Selection never under chrome. When a panel opens over it, the camera eases it clear by the overlap plus 24 px."
 *
 * The camera moves use camera.ts (fitBox, createFlight, runFlight); the ease clear of the panel is a straight shift
 * on springs.camera over --dur-camera, 360 ms (V3-01 Motion: the camera moves on that spring only).
 */
import { CAMERA_SHIFT_MS, cameraShiftProgress, fitBox, type Box, type Camera, type Flight, type Insets } from "../camera.js";
import { HEADER_ROOM } from "../doc.js";

export const RAIL_LEFT = 12;
export const RAIL_TOP = 64;
export const RAIL_WIDTH = 44;
/** The hairline between the rail and an open panel. */
export const RAIL_HAIRLINE = 1;
/** How far a moved camera keeps a frame from the panel's edge (E02: "the overlap plus 24 px"). */
export const CLEAR = 24;
/** The open dock reaches down to 12 px from the bottom. */
export const RAIL_BOTTOM = 12;

/** The canvas edges the camera keeps a flown-to frame inside, with no panel open (as fit, doc.ts FIT_INSETS). */
const BASE_INSETS: Insets = { top: 72, right: 48, bottom: 88, left: 48 };

/** The screen x of the side island's right edge, with the panel `width` px wide. */
export function panelRight(width: number): number {
  return RAIL_LEFT + RAIL_WIDTH + RAIL_HAIRLINE + width;
}

/** The gap V3-06's safe area keeps from the inspector's edge (T-LS-02: 1440 - 12 - 296 - 16 = 1116). */
export const INSPECTOR_GAP = 16;

/**
 * V3-06 › Safe area: the window's x span left for the canvas, minus every open island: right of the side island (the
 * rail alone when no panel is open) and left of the inspector (or the window's 12 px edge).
 */
export function safeArea(open: { panel: number | null; inspector: number | null }, vw: number): { left: number; right: number } {
  const left = open.panel == null ? RAIL_LEFT + RAIL_WIDTH : panelRight(open.panel);
  const right = open.inspector == null ? vw - RAIL_LEFT : vw - RAIL_LEFT - open.inspector - INSPECTOR_GAP;
  return { left, right };
}

/**
 * MO-LS-4: the x pan that brings a frame (its screen span) fully inside the safe area; 0 when it is inside already. A
 * frame wider than the safe area has its left edge brought in.
 */
export function cameraNudge(frame: { left: number; right: number }, safe: { left: number; right: number }): number {
  if (frame.left < safe.left) return safe.left - frame.left;
  if (frame.right > safe.right) return Math.max(safe.right - frame.right, safe.left - frame.left);
  return 0;
}

/** The canvas left for the frames: under the islands, and right of the open panel by CLEAR, if one is open. */
export function insetsFor(panelWidth: number | null): Insets {
  return panelWidth == null
    ? BASE_INSETS
    : {
        ...BASE_INSETS,
        left: Math.max(BASE_INSETS.left, panelRight(panelWidth) + CLEAR),
      };
}

/** A frame with the header above it, in canvas px. */
export function frameBox(f: Box): Box {
  return { x: f.x, y: f.y - HEADER_ROOM, w: f.w, h: f.h + HEADER_ROOM };
}

/** A row's click: the frame centred in the free canvas at the current zoom, or zoomed out until it fits. */
export function flyTarget(cam: Camera, frame: Box, vw: number, vh: number, panelWidth: number | null): Camera {
  return fitBox(frameBox(frame), vw, vh, insetsFor(panelWidth), cam.zoom);
}

/** A row's double-click, as F: the frame fitted in the free canvas, at most at 100%. */
export function focusTarget(frame: Box, vw: number, vh: number, panelWidth: number | null): Camera {
  return fitBox(frameBox(frame), vw, vh, insetsFor(panelWidth), 1);
}

/**
 * The camera that moves the selected `frame` clear of a panel `panelWidth` wide that just opened over it: right by
 * the overlap plus 24 px. Null when nothing needs to move (the frame is right of the panel already, or off screen
 * above, below or to the left of it).
 */
export function clearOfPanel(cam: Camera, frame: Box, vw: number, vh: number, panelWidth: number): Camera | null {
  const b = frameBox(frame);
  const left = b.x * cam.zoom + cam.x;
  const right = (b.x + b.w) * cam.zoom + cam.x;
  const top = b.y * cam.zoom + cam.y;
  const bottom = (b.y + b.h) * cam.zoom + cam.y;
  const edge = panelRight(panelWidth);
  if (right <= RAIL_LEFT || left >= edge || bottom <= RAIL_TOP || top >= vh - RAIL_BOTTOM || left > vw) return null;
  return { ...cam, x: cam.x + (edge + CLEAR - left) };
}

/**
 * MO-LS-4 for the whole frame selection (a marquee selects several, SH-1): the camera that moves every selected frame
 * the panel opened over clear of it, so the one furthest under it sets the shift. Frames above or below the panel, or
 * already right of it, never move it on their own: the same per-frame test as the canvas's (camera.ts clearOfChrome),
 * so the panel moves exactly when the canvas yields for a covered selection. Null when no selected frame is covered.
 */
export function clearOfPanelAll(cam: Camera, frames: readonly Box[], vw: number, vh: number, panelWidth: number): Camera | null {
  let to: Camera | null = null;
  for (const f of frames) {
    const t = clearOfPanel(cam, f, vw, vh, panelWidth);
    if (t && (!to || t.x > to.x)) to = t;
  }
  return to;
}

/** A CSS cubic-bezier(x1, y1, x2, y2) as a function of time 0..1. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const at = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  const slope = (a: number, b: number, s: number) => 3 * a * (1 - s) ** 2 + 6 * (b - a) * s * (1 - s) + 3 * (1 - b) * s * s;
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let s = t;
    for (let i = 0; i < 8; i++) {
      const d = slope(x1, x2, s);
      if (Math.abs(d) < 1e-6) break;
      s -= (at(x1, x2, s) - t) / d;
      s = Math.min(1, Math.max(0, s));
    }
    return at(y1, y2, s);
  };
}

/** --ease-in-out (docs/polish.md). */
export const easeInOut = cubicBezier(0.65, 0, 0.35, 1);
/** --dur-camera: the camera shift clear of an opening panel (V3-01: the camera moves on springs.camera only). */
export const SHIFT_MS = CAMERA_SHIFT_MS;

/** The camera easing from `from` to `to` in a straight line on springs.camera, as a camera.ts Flight for runFlight. */
export function shiftFlight(from: Camera, to: Camera, reducedMotion = false, duration = SHIFT_MS): Flight {
  const ms = reducedMotion ? 0 : duration;
  return {
    from,
    to,
    duration: ms,
    at: (t) => {
      if (ms <= 0 || t >= ms) return to;
      if (t <= 0) return from;
      const p = cameraShiftProgress(t, ms);
      return {
        zoom: from.zoom + (to.zoom - from.zoom) * p,
        x: from.x + (to.x - from.x) * p,
        y: from.y + (to.y - from.y) * p,
      };
    },
  };
}
