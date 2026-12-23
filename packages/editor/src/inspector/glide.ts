/**
 * The inspector's camera moves (master doc › E02 Inventory, Geometry: "Selection. Never under chrome. When a panel
 * opens over it, the camera eases it clear by the overlap plus 24 px"; E09 IN-11 "Click flies there"). Best-effort,
 * on main's camera.ts (`fitBox`, `createFlight`, `runFlight`) and the view store's `setCamera`: any other camera
 * change (a wheel, a drag, a key) stops a move where it is (SH-2).
 *
 * The geometry is pure and unit tested; `glide` and `flyTo` drive the view store on animation frames.
 */
import { CAMERA_SHIFT_MS, cameraShiftProgress, createFlight, fitBox, runFlight, type Camera } from "../camera.js";
import { HEADER_ROOM, type Frame } from "../doc.js";
import { RAIL_LEFT, RAIL_WIDTH } from "../panels/geometry.js";
import type { CameraRequest } from "../cameraRequest.js";
import type { ViewStore } from "../view.js";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** E02 Geometry: 12 px from the window's edge, 64 px from the top (under the islands) and the bottom (the navigator). */
export const EDGE = 12;
export const TOP = 64;
export const BOTTOM = 64;
/** The selection clears a panel by this much. */
export const CLEAR = 24;
/**
 * The left edge a camera move keeps the selection right of: the rail column (12 to 52 px) plus 12 px, so a frame's
 * header never parks under the rail (#1089: a wide frame used to end at x 12).
 */
export const RAIL_EDGE = RAIL_LEFT + RAIL_WIDTH + EDGE;
/** V3-01 Motion: the camera shifts on springs.camera over --dur-camera (360 ms), never --ease-in-out. */
export const GLIDE_MS = CAMERA_SHIFT_MS;

/** Where the inspector sits in a `vw` × `vh` canvas, `width` wide. */
export function panelRect(vw: number, vh: number, width: number): { left: number; right: number; top: number; bottom: number } {
  return {
    left: vw - EDGE - width,
    right: vw - EDGE,
    top: TOP,
    bottom: vh - BOTTOM,
  };
}

/**
 * How far to move the camera along x (screen px; negative moves the canvas left) so `sel` clears the panel by `gap`:
 * 0 when they don't overlap. The selection's left edge never goes past the window's edge, so a selection wider than
 * the room left moves only as far as that.
 */
export function clearShift(sel: Rect, panel: { left: number; top: number; bottom: number }, edge = EDGE, gap = CLEAR): number {
  if (sel.width <= 0 || sel.height <= 0) return 0;
  const across = sel.y < panel.bottom && sel.y + sel.height > panel.top;
  const overlap = sel.x + sel.width - panel.left;
  if (!across || overlap <= 0) return 0;
  const shift = Math.max(0, Math.min(overlap + gap, sel.x - edge));
  return shift ? -shift : 0;
}

/**
 * clearShift for several selected frames (a marquee selects several, SH-1; #1157): the shift that clears every one the
 * panel covers, so the one furthest under it sets it. Frames above or below the panel never move it on their own. The
 * leftmost selected frame's edge never goes past the window's edge, as with one.
 */
export function clearShiftAll(sels: readonly Rect[], panel: { left: number; top: number; bottom: number }, edge = EDGE, gap = CLEAR): number {
  let dx = 0;
  let left = Number.POSITIVE_INFINITY;
  for (const r of sels) {
    if (r.width <= 0 || r.height <= 0) continue;
    left = Math.min(left, r.x);
    dx = Math.min(dx, clearShift(r, panel, edge, gap));
  }
  const shift = Math.min(-dx, Math.max(0, left - edge));
  return shift > 0 ? -shift : 0;
}

/** A frame (and its header) on screen under `cam`. */
export function frameRect(f: Pick<Frame, "x" | "y" | "w" | "h">, cam: Camera): Rect {
  return {
    x: cam.x + f.x * cam.zoom,
    y: cam.y + (f.y - HEADER_ROOM) * cam.zoom,
    width: f.w * cam.zoom,
    height: (f.h + HEADER_ROOM) * cam.zoom,
  };
}

/** An element's box (the frame's viewport px) on screen under `cam`. */
export function elementRect(f: Pick<Frame, "x" | "y">, box: Rect, cam: Camera): Rect {
  return {
    x: cam.x + (f.x + box.x) * cam.zoom,
    y: cam.y + (f.y + box.y) * cam.zoom,
    width: box.width * cam.zoom,
    height: box.height * cam.zoom,
  };
}

const clock = {
  now: () => performance.now(),
  frame: (cb: () => void) => requestAnimationFrame(cb),
  cancel: (id: number) => cancelAnimationFrame(id),
};

/** Stops `stop` when the camera changes to anything but what `mine` last set. */
function stopOnInput(view: ViewStore, mine: { cam: Camera | null }, stop: () => void): () => void {
  return view.subscribe((s, prev) => {
    if (s.camera !== prev.camera && s.camera !== mine.cam) stop();
  });
}

/** Moves the camera to `to` over GLIDE_MS on springs.camera; reduced motion jumps. Returns stop. */
export function glide(view: ViewStore, to: Camera, ms = GLIDE_MS, kind: CameraRequest = "panel"): () => void {
  const from = view.getState().camera;
  const mine: { cam: Camera | null } = { cam: null };
  const apply = (c: Camera) => {
    mine.cam = c;
    // Unnamed, the inspector opening over a selection (V3-07 MO-INS-2): the panel's room, a pan only (CS-1).
    view.getState().setCamera(c, kind);
    mine.cam = view.getState().camera;
  };
  if (view.getState().reducedMotion || ms <= 0) {
    apply(to);
    return () => {};
  }
  const start = clock.now();
  let id = 0;
  let live = true;
  const off = stopOnInput(view, mine, () => stop());
  const stop = () => {
    if (!live) return;
    live = false;
    clock.cancel(id);
    off();
  };
  const tick = () => {
    if (!live) return;
    const p = cameraShiftProgress(clock.now() - start, ms);
    apply({
      zoom: from.zoom + (to.zoom - from.zoom) * p,
      x: from.x + (to.x - from.x) * p,
      y: from.y + (to.y - from.y) * p,
    });
    if (p >= 1) stop();
    else id = clock.frame(tick);
  };
  id = clock.frame(tick);
  return stop;
}

/**
 * IN-11: flies the camera to `f` (the F flight, spring.camera), fitting it in what the inspector leaves of a `vw` × `vh`
 * canvas, at most at 100%. Returns stop; any other camera change stops it too.
 */
export function flyTo(view: ViewStore, f: Pick<Frame, "x" | "y" | "w" | "h">, vw: number, vh: number, panelWidth: number): () => void {
  const insets = {
    top: 72,
    right: EDGE + panelWidth + CLEAR,
    bottom: 88,
    left: RAIL_EDGE,
  };
  const to = fitBox({ x: f.x, y: f.y - HEADER_ROOM, w: f.w, h: f.h + HEADER_ROOM }, vw, vh, insets, 1);
  const { camera, reducedMotion } = view.getState();
  const flight = createFlight(camera, to, vw, vh, reducedMotion);
  const mine: { cam: Camera | null } = { cam: null };
  let ended = false;
  let off = () => {};
  const stop = runFlight(
    flight,
    (c) => {
      mine.cam = c;
      view.getState().setCamera(c, "focus");
      mine.cam = view.getState().camera;
    },
    clock,
    () => {
      ended = true;
      off();
    },
  );
  if (!ended) off = stopOnInput(view, mine, stop);
  return stop;
}
