/**
 * The camera's rules (master doc › E03 Canvas, SH-1 grid and SH-2 camera; docs/polish.md, "Focus a screen (F)"),
 * pure and DOM-free so they can be tested without a browser: the zoom presets and ⌘+ / ⌘− stepping, zoom about the
 * pointer, the grid's spacing per zoom, fitting a box (⇧1, ⇧2), the soft bounds and their ease back, the F flight
 * on spring.camera, and the per-person, per-project saved camera.
 *
 * A camera draws the canvas point (cx, cy) at screen (cx * zoom + x, cy * zoom + y), the same shape as the camera in
 * the view store (#376's `Camera`), so the two are interchangeable. The canvas wires these to input; nothing here
 * reads the DOM or the clock except `runFlight`, which takes its clock and frame scheduler as arguments.
 */
import { dur, springs } from "@inspa/kit/motion";

/** The camera: a point at canvas (cx, cy) is drawn at screen (cx * zoom + x, cy * zoom + y). */
export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

/** A box in canvas px. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The camera's zoom range (SH-2): 4% to 400%. */
export const CAMERA_MIN_ZOOM = 0.04;
export const CAMERA_MAX_ZOOM = 4;

/** ⌘+ / ⌘− step through these (SH-2): 4, 10, 25, 50, 75, 100, 150, 200 and 400%. */
export const ZOOM_PRESETS: readonly number[] = Object.freeze([0.04, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 4]);

/** How close a zoom must be to a preset to count as on it (a fit at 99.99% steps to 150%, not to 100%; #406). */
const PRESET_EPS = 1e-3;

export function clampCameraZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(CAMERA_MAX_ZOOM, Math.max(CAMERA_MIN_ZOOM, zoom));
}

/**
 * The next preset above (`dir` 1, ⌘+) or below (`dir` -1, ⌘−) `zoom`. From between two presets it goes to the
 * nearer one that way (56% steps to 75% or 50%); at either end of the range it stays there.
 */
export function stepZoom(zoom: number, dir: 1 | -1): number {
  // Not clamped first: from below 4% the next preset up is 4%, from above 400% the next one down is 400%.
  const z = Number.isFinite(zoom) ? zoom : 1;
  if (dir > 0) {
    for (const p of ZOOM_PRESETS) if (p > z * (1 + PRESET_EPS)) return p;
    return CAMERA_MAX_ZOOM;
  }
  for (let i = ZOOM_PRESETS.length - 1; i >= 0; i--) if (ZOOM_PRESETS[i]! < z * (1 - PRESET_EPS)) return ZOOM_PRESETS[i]!;
  return CAMERA_MIN_ZOOM;
}

/** The camera at `zoom` (clamped to the range), with the screen point (px, py) kept over the same canvas point. */
export function zoomCameraTo(cam: Camera, zoom: number, px: number, py: number): Camera {
  const z = clampCameraZoom(zoom);
  const k = z / cam.zoom;
  return { zoom: z, x: px - (px - cam.x) * k, y: py - (py - cam.y) * k };
}

/** Pinch and ⌘-scroll: zoom by `factor` about the pointer at screen (px, py), direct, no easing. */
export function zoomCameraAt(cam: Camera, factor: number, px: number, py: number): Camera {
  return zoomCameraTo(cam, cam.zoom * factor, px, py);
}

/**
 * The one step rule for ⌘+ / ⌘− and the navigator's − and + (SH-2, SH-4): the next preset from the zoom the readout
 * shows (rounded to 1%), so every step changes the readout. A fit that lands at 99.6% reads 100%: + goes to 150%,
 * never to exactly 100%.
 */
export function readoutStep(zoom: number, dir: 1 | -1): number {
  return stepZoom(Math.round(zoom * 100) / 100, dir);
}

/** ⌘+ / ⌘−: the next preset that way (readoutStep), about the screen point (px, py) (the window's centre for the keys). */
export function stepCamera(cam: Camera, dir: 1 | -1, px: number, py: number): Camera {
  return zoomCameraTo(cam, readoutStep(cam.zoom, dir), px, py);
}

/** The canvas point drawn at screen (px, py). */
export function toCanvas(cam: Camera, px: number, py: number): { x: number; y: number } {
  return { x: (px - cam.x) / cam.zoom, y: (py - cam.y) / cam.zoom };
}

/**
 * The grid's dot spacing in canvas px at `zoom` (SH-1): every 20 px at 50% and above, every 40 px from 25% to 50%,
 * and no grid (null) below 25%.
 */
export function gridSpacing(zoom: number): number | null {
  if (zoom >= 0.5) return 20;
  if (zoom >= 0.25) return 40;
  return null;
}

/** The window's edges the islands keep. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * The camera that shows `box` whole and centred in a `vw` × `vh` window, inside `insets`, at most at `maxZoom`
 * (⇧1 fits all at most at 100%; ⇧2 and F may go closer) and never outside the zoom range.
 */
export function fitBox(box: Box, vw: number, vh: number, insets: Insets = NO_INSETS, maxZoom = 1): Camera {
  const aw = Math.max(1, vw - insets.left - insets.right);
  const ah = Math.max(1, vh - insets.top - insets.bottom);
  const zoom = clampCameraZoom(Math.min(maxZoom, aw / Math.max(1, box.w), ah / Math.max(1, box.h)));
  return {
    zoom,
    x: insets.left + (aw - box.w * zoom) / 2 - box.x * zoom,
    y: insets.top + (ah - box.h * zoom) / 2 - box.y * zoom,
  };
}

// ---- The safe area (V3-02 Canvas › Anatomy, "Safe area"; T-CV-01, T-CV-02) ----

/** The margin the safe area keeps inside the chrome, in screen px. */
export const SAFE_MARGIN = 24;
/** The bottom of the top islands (12 px from the top, 44 px tall). */
export const ISLANDS_BOTTOM = 56;
/** A frame's header lane on screen: 24 px tall and 4 px above the frame (V3-02 › Header lane). */
export const HEADER_LANE = 28;

/** The open chrome a safe area is cut from, in the canvas's screen px. */
export interface Chrome {
  vw: number;
  vh: number;
  /** The side island (rail, and the panel when it is open): its right edge. */
  left: { open: boolean; right: number };
  /** The inspector: its left edge; a closed inspector takes no room. */
  inspector: { open: boolean; left: number };
  /** The top of the composer stack (the composer and the run stack above it). */
  composerTop: number;
  /** The lowest top edge of chrome along the top (the islands, or a bar under them); the islands' 56 when omitted. */
  top?: number;
}

/**
 * The safe area: what fit, focus and first open aim at. The canvas minus the top islands, the side island (rail or
 * rail and panel), the inspector when it is open and the composer stack, plus 24 px, as insets from the window's
 * edges. Computed here only; the canvas reads the chrome's rects and passes this to fitBox everywhere.
 */
export function safeArea(c: Chrome): Insets {
  return {
    top: Math.max(0, c.top ?? ISLANDS_BOTTOM) + SAFE_MARGIN,
    left: Math.max(0, c.left.right) + SAFE_MARGIN,
    right: (c.inspector.open ? Math.max(0, c.vw - c.inspector.left) : 0) + SAFE_MARGIN,
    bottom: Math.max(0, c.vh - c.composerTop) + SAFE_MARGIN,
  };
}

/**
 * The camera that shows `frames` whole in the safe area `insets`, with each frame's 28 px header lane above it (the
 * lane is screen-sized, so it is room on screen, not canvas px), centred, at most at `maxZoom`.
 */
export function fitFrames(frames: readonly Box[], vw: number, vh: number, insets: Insets, maxZoom = 1): Camera {
  const box = unionBox(frames);
  if (!box) return { x: vw / 2, y: vh / 2, zoom: 1 };
  return fitBox(box, vw, vh, { ...insets, top: insets.top + HEADER_LANE }, maxZoom);
}

/**
 * V3-02 MO-CV-3: the camera after the safe area changes from `prev` to `next` (a side panel or the right slot opening or
 * closing). It pans by the change in the safe area's centre, and then makes sure no frame that was whole in `prev` ends
 * under the chrome: a further pan that brings them inside `next`, or, when they are wider than `next` at this zoom, the
 * fit of them in `next` (never zooming in). Frames that were off screen or cut by an edge don't count, so a camera
 * zoomed into one screen just pans with the centre. Null when nothing needs to move.
 *
 * `keep` is the selection (its frames' boxes), when something is selected. Making room for a covered selection is the
 * chrome's own (V3-06 MO-LS-4, V3-07 MO-INS-1, an x shift), so this moves only when each kept box is already clear of
 * the new chrome on x (strictly: then the chrome's shift is 0 and the two never race) and stays clear at the result;
 * otherwise null. With a selection the move is only what keeps the frames clear (no pan with the centre): the
 * inspector opening over a selection moves the camera only when something would be covered (MO-INS-1, "as MO-LS-4").
 */
export function keepInSafe(
  cam: Camera,
  frames: readonly Box[],
  prev: Insets,
  next: Insets,
  vw: number,
  vh: number,
  keep: readonly Box[] = [],
  band = true,
  rows?: ChromeRows,
): Camera | null {
  if (!clearOfChrome(cam, keep, next, vw, band, rows)) return null;
  const to = moveInSafe(cam, frames, prev, next, vw, vh, keep.length === 0);
  return to && clearOf(to, keep, next, vw, 0.5, rows) ? to : null;
}

/**
 * V3-02 MO-CV-3 when the chrome's own shift moves a covered selection (V3-06 MO-LS-4): `to` is that shift from `cam`,
 * as the safe area goes from `prev` to `next`. When it would carry a frame that was whole in `prev` out of `next` (the
 * audit's #1157 case: the inspector already open over the right-hand frames, then a panel opening over the selection
 * on the left pushes them under the inspector), the camera that keeps every such frame, the selection with them,
 * inside `next` instead: a pan when one is enough, else their fit in `next`, which only zooms out (PM-Specs-CS States,
 * 12 Dec: a panel zooms out only when no pan can clear the selection). Otherwise `to`, unchanged. `keep` is the
 * selection's boxes; the result always leaves them inside `next` on x, or it is `to`.
 */
export function shiftKeepingRoom(
  cam: Camera,
  to: Camera,
  frames: readonly Box[],
  keep: readonly Box[],
  prev: Insets,
  next: Insets,
  vw: number,
  vh: number,
): Camera {
  const whole = frames.filter((f) => insideSafe(cam, f, prev, vw, vh));
  if (whole.every((f) => insideSafe(to, f, next, vw, vh))) return to;
  const room = moveInSafe(cam, frames, prev, next, vw, vh, false);
  return room && clearOnX(room, keep, next, vw, 1) ? room : to;
}

/** Whether frame `f` and its header lane are inside the safe area `s` at `cam`, within a pixel. */
function insideSafe(cam: Camera, f: Box, s: Insets, vw: number, vh: number): boolean {
  return (
    f.x * cam.zoom + cam.x >= s.left - 1 &&
    (f.x + f.w) * cam.zoom + cam.x <= vw - s.right + 1 &&
    f.y * cam.zoom + cam.y - HEADER_LANE >= s.top - 1 &&
    (f.y + f.h) * cam.zoom + cam.y <= vh - s.bottom + 1
  );
}

/** A band of screen rows, in px from the canvas's top: [top, bottom). */
export interface Rows {
  top: number;
  bottom: number;
}

/**
 * The rows the side chrome covers on each side: the left panel's (MO-LS-4 clearOfPanel's RAIL_TOP to vh - RAIL_BOTTOM)
 * and the inspector's (MO-INS-1 panelRect's TOP to vh - BOTTOM). A box entirely above or below one is never under it,
 * whatever its x (#1157 part 4).
 */
export interface ChromeRows {
  left: Rows;
  right: Rows;
}

/**
 * Whether every box in `keep` is clear of the chrome itself at `cam`: inside `next` on x give or take its 24 px margin,
 * less 1 px, or (given `rows`) entirely above or below that side's chrome. The chrome's own shift (MO-LS-4 clearOfPanel, MO-INS-1 clearShift) moves only a selection that overlaps
 * it, so a selection in the margin band, not under the chrome, is the canvas's to keep clear (#1157 part 3); the
 * 1 px keeps the two disjoint, so they never race. That holds only where the chrome is as wide as its store says
 * (xl): at lg and md the CSS draws the inspector and the panel narrower than the width MO-INS-1 and MO-LS-4 test
 * against, so there `band` is false and the selection must be inside `next` itself (the strict gate).
 */
export function clearOfChrome(cam: Camera, keep: readonly Box[], next: Insets, vw: number, band = true, rows?: ChromeRows): boolean {
  return clearOf(cam, keep, next, vw, band ? SAFE_MARGIN - 1 : 0, rows);
}

/**
 * clearOnX, where a box entirely above or below a side's chrome `rows` counts as clear of that side whatever its x:
 * the chrome's own shift (MO-LS-4, MO-INS-1) moves only a selection that overlaps it on y too, so such a box is the
 * canvas's to keep the others clear around (#1157 part 4). 1 px short of touching, as `slack` on x, so the two stay
 * disjoint. With no `rows`, x alone (as clearOnX). Pass the boxes with their header lane, as the chrome measures them.
 */
function clearOf(cam: Camera, keep: readonly Box[], next: Insets, vw: number, slack: number, rows?: ChromeRows): boolean {
  return keep.every((f) => {
    const top = f.y * cam.zoom + cam.y;
    const bottom = (f.y + f.h) * cam.zoom + cam.y;
    const off = (r: Rows | undefined) => !!r && (bottom <= r.top - 1 || top >= r.bottom + 1);
    return (f.x * cam.zoom + cam.x >= next.left - slack || off(rows?.left)) && ((f.x + f.w) * cam.zoom + cam.x <= vw - next.right + slack || off(rows?.right));
  });
}

/** Whether every box in `keep` is inside the safe area `next` on x at `cam` (within `slack` px). */
export function clearOnX(cam: Camera, keep: readonly Box[], next: Insets, vw: number, slack = 0): boolean {
  return keep.every((f) => f.x * cam.zoom + cam.x >= next.left - slack && (f.x + f.w) * cam.zoom + cam.x <= vw - next.right + slack);
}

function moveInSafe(cam: Camera, frames: readonly Box[], prev: Insets, next: Insets, vw: number, vh: number, centred: boolean): Camera | null {
  const screen = (f: Box) => ({
    left: f.x * cam.zoom + cam.x,
    right: (f.x + f.w) * cam.zoom + cam.x,
    top: f.y * cam.zoom + cam.y - HEADER_LANE,
    bottom: (f.y + f.h) * cam.zoom + cam.y,
  });
  const inside = (r: ReturnType<typeof screen>, s: Insets) =>
    r.left >= s.left - 1 && r.right <= vw - s.right + 1 && r.top >= s.top - 1 && r.bottom <= vh - s.bottom + 1;
  const centre = centred ? (next.left - prev.left - (next.right - prev.right)) / 2 : 0;
  const whole = frames.filter((f) => inside(screen(f), prev));
  const box = unionBox(whole);
  let dx = centre;
  if (box) {
    const left = box.x * cam.zoom + cam.x + centre;
    const right = (box.x + box.w) * cam.zoom + cam.x + centre;
    const sl = next.left;
    const sr = vw - next.right;
    if (right - left > sr - sl + 1) return fitFrames(whole, vw, vh, next, cam.zoom);
    // Within a pixel is inside (as `inside`), so an unchanged safe area never nudges a fitted camera.
    if (left < sl - 1) dx += sl - left;
    else if (right > sr + 1) dx += sr - right;
  }
  return Math.abs(dx) < 0.5 ? null : { ...cam, x: cam.x + dx };
}

// ---- The camera spring (V3-02 MO-CV-1; V3-01 M2 "springs, not timers") ----

export interface CameraSpring {
  /** A new target: the camera bends toward it from where it is, keeping its velocity. */
  retarget: (to: Camera) => void;
  /** Advances `ms` (any length: it integrates in small fixed steps) and returns the camera. */
  step: (ms: number) => Camera;
  camera: () => Camera;
  target: () => Camera;
  /** At rest on the target. */
  done: () => boolean;
}

/** The integration step: small enough that a 16 ms frame and three 5.33 ms ones land in the same place. */
const SPRING_DT_S = 1 / 1000;

/**
 * springs.camera (mass 1; no overshoot) on the camera, retargetable: the window's centre travels in canvas px
 * and the zoom in log space (so a zoom in and a zoom out feel the same), each on the same spring. Time-based, so a
 * dropped frame never bends the path. With reduced motion it jumps.
 */
export function createCameraSpring(
  from: Camera,
  vw: number,
  vh: number,
  reducedMotion = false,
  spring: { stiffness: number; damping: number } = SPRING_CAMERA,
): CameraSpring {
  const { stiffness: k, damping: d } = spring;
  const centre = (c: Camera) => toCanvas(c, vw / 2, vh / 2);
  let cur = { ...from };
  let goal = { ...from };
  let p = { ...centre(from), lz: Math.log(from.zoom) };
  let v = { x: 0, y: 0, lz: 0 };
  let t = { ...p };
  let rest = true;
  const settle = () => {
    cur = { ...goal };
    p = { ...centre(goal), lz: Math.log(goal.zoom) };
    v = { x: 0, y: 0, lz: 0 };
    rest = true;
  };
  return {
    retarget: (to) => {
      goal = { ...to };
      t = { ...centre(to), lz: Math.log(to.zoom) };
      rest = false;
      if (reducedMotion) settle();
    },
    step: (ms) => {
      if (rest) return cur;
      let left = Math.max(0, ms) / 1000;
      while (left > 1e-9) {
        const h = Math.min(SPRING_DT_S, left);
        left -= h;
        // Semi-implicit Euler: velocity first, then position.
        v.x += (-k * (p.x - t.x) - d * v.x) * h;
        v.y += (-k * (p.y - t.y) - d * v.y) * h;
        v.lz += (-k * (p.lz - t.lz) - d * v.lz) * h;
        p.x += v.x * h;
        p.y += v.y * h;
        p.lz += v.lz * h;
      }
      const zoom = clampCameraZoom(Math.exp(p.lz));
      cur = { zoom, x: vw / 2 - p.x * zoom, y: vh / 2 - p.y * zoom };
      // At rest when everything is within a quarter pixel on screen and still.
      const off = Math.max(Math.abs(cur.x - goal.x), Math.abs(cur.y - goal.y), Math.abs(cur.zoom - goal.zoom) * Math.max(vw, vh));
      const speed = Math.max(Math.abs(v.x), Math.abs(v.y)) * zoom + Math.abs(v.lz) * Math.max(vw, vh);
      if (off < 0.25 && speed < 5) settle();
      return cur;
    },
    camera: () => cur,
    target: () => goal,
    done: () => rest,
  };
}

/** The box round `boxes`, or null when there are none. */
export function unionBox(boxes: readonly Box[]): Box | null {
  if (!boxes.length) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const b of boxes) {
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * The ids of the boxes a marquee from canvas (x0, y0) to (x1, y1) touches (SH-1, "Drag empty marquee-selects frames"),
 * in their order. Touching is enough: a box only partly inside is selected.
 */
export function boxesInMarquee<T extends Box & { id: string }>(boxes: readonly T[], x0: number, y0: number, x1: number, y1: number): string[] {
  const l = Math.min(x0, x1);
  const r = Math.max(x0, x1);
  const t = Math.min(y0, y1);
  const b = Math.max(y0, y1);
  return boxes.filter((f) => f.x < r && f.x + f.w > l && f.y < b && f.y + f.h > t).map((f) => f.id);
}

// ---- Soft bounds (SH-2: "the content box plus one window; past it the camera eases back") ----

/**
 * The nearest camera inside the soft bounds of `content` in a `vw` × `vh` window: the canvas point at the window's
 * centre stays inside the content box grown by one window (half a window each side, in canvas px at this zoom). At
 * the bound the content's edge meets the window's edge, so the content can never be panned out of sight. Returns
 * `cam` itself when it is already inside (or there is no content).
 */
export function boundCamera(cam: Camera, content: Box | null, vw: number, vh: number): Camera {
  if (!content) return cam;
  const hw = vw / 2 / cam.zoom;
  const hh = vh / 2 / cam.zoom;
  const c = toCanvas(cam, vw / 2, vh / 2);
  const cx = Math.min(content.x + content.w + hw, Math.max(content.x - hw, c.x));
  const cy = Math.min(content.y + content.h + hh, Math.max(content.y - hh, c.y));
  if (cx === c.x && cy === c.y) return cam;
  return {
    zoom: cam.zoom,
    x: vw / 2 - cx * cam.zoom,
    y: vh / 2 - cy * cam.zoom,
  };
}

/** How fast the camera eases back inside the bounds: the gap shrinks by e every this many ms. */
export const BOUNDS_EASE_MS = 90;
/** A gap smaller than this on screen is closed at once. */
const SNAP_PX = 0.5;

/**
 * One frame of the ease back: the camera `dt` ms later, moved toward `target` (boundCamera's answer) and on it once
 * the gap is under half a pixel. Reduced motion jumps (SY-2: instant camera).
 */
export function easeCamera(cam: Camera, target: Camera, dt: number, reducedMotion = false): Camera {
  if (reducedMotion) return target;
  const a = 1 - Math.exp(-Math.max(0, dt) / BOUNDS_EASE_MS);
  const next = {
    zoom: cam.zoom + (target.zoom - cam.zoom) * a,
    x: cam.x + (target.x - cam.x) * a,
    y: cam.y + (target.y - cam.y) * a,
  };
  if (Math.abs(next.x - target.x) < SNAP_PX && Math.abs(next.y - target.y) < SNAP_PX && Math.abs(next.zoom - target.zoom) < 1e-4) return target;
  return next;
}

// ---- The F flight (SH-2, docs/polish.md: spring.camera, 240 to 340 ms, out a little, travel, in) ----

/**
 * The kit's springs.camera (V3-01 Motion), mass 1, integrated here in JS: never the CSS --spring-camera linear(),
 * whose envelope reaches only 0.976 before its last step to 1 (#1089).
 */
export const SPRING_CAMERA = Object.freeze({ ...springs.camera, mass: 1 });
export const FLIGHT_MIN_MS = 240;
export const FLIGHT_MAX_MS = 340;

/** The spring's progress from 0 to 1 at `t` seconds (an under- or critically damped spring from rest). */
export function springProgress(t: number, s: { stiffness: number; damping: number; mass: number } = SPRING_CAMERA): number {
  if (t <= 0) return 0;
  const w0 = Math.sqrt(s.stiffness / s.mass);
  const zeta = s.damping / (2 * Math.sqrt(s.stiffness * s.mass));
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t));
  }
  return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
}

/** When spring.camera has settled to within 0.1%: its natural length, which the flight's duration rescales. */
function settleSeconds(): number {
  let t = 0;
  for (let i = 0; i < 4000; i++, t += 0.001) {
    let still = true;
    for (let u = t; u < t + 0.3; u += 0.01) if (Math.abs(1 - springProgress(u)) > 1e-3) still = false;
    if (still) return t;
  }
  return t;
}
const SPRING_SETTLE_S = settleSeconds();
/** The spring's progress at its settle point: the flight divides by it, so it reaches exactly 1 at `duration`. */
const SPRING_SETTLE_P = springProgress(SPRING_SETTLE_S);

/** --dur-camera (V3-01 › The springs): how long a short camera shift (clearing a panel or the inspector) lasts. */
export const CAMERA_SHIFT_MS: number = dur.camera;

/**
 * springs.camera's progress (0 to 1) `ms` into a camera shift `duration` long: the spring's settle rescaled to
 * `duration`, so it reaches exactly 1 there, as the F flight does. No overshoot (the camera never bounces).
 */
export function cameraShiftProgress(ms: number, duration = CAMERA_SHIFT_MS): number {
  if (ms <= 0) return 0;
  if (ms >= duration) return 1;
  return Math.min(1, springProgress((ms / duration) * SPRING_SETTLE_S) / SPRING_SETTLE_P);
}

export interface Flight {
  from: Camera;
  to: Camera;
  /** How long the flight takes, in ms: 240 to 340, longer for farther; 0 with reduced motion. */
  duration: number;
  /** The camera `ms` after the flight started; the target from `duration` on. Stopping a flight is keeping at(t). */
  at: (ms: number) => Camera;
}

/**
 * The F flight from `from` to `to` in a `vw` × `vh` window: the window's centre travels on spring.camera while the
 * zoom goes out a little and back in (more for a farther trip, never past the zoom range), 240 to 340 ms long, the
 * farther the longer. With reduced motion it is a jump: duration 0.
 */
export function createFlight(from: Camera, to: Camera, vw: number, vh: number, reducedMotion = false): Flight {
  const c0 = toCanvas(from, vw / 2, vh / 2);
  const c1 = toCanvas(to, vw / 2, vh / 2);
  // How far, in windows at the nearer of the two zooms, plus how far the zoom changes (in doublings).
  const diag = Math.max(1, Math.hypot(vw, vh));
  const windows = (Math.hypot(c1.x - c0.x, c1.y - c0.y) * Math.max(from.zoom, to.zoom)) / diag;
  const doublings = Math.abs(Math.log2(to.zoom / from.zoom));
  const reach = windows + doublings / 2;
  const duration = reducedMotion ? 0 : Math.round(Math.min(FLIGHT_MAX_MS, FLIGHT_MIN_MS + 80 * reach));
  // Out a little: at the middle of the trip the zoom is this far below the straight log-line, up to a halving.
  const dip = Math.log(1 + Math.min(1, windows / 2));
  const l0 = Math.log(from.zoom);
  const l1 = Math.log(to.zoom);
  const at = (ms: number): Camera => {
    if (duration <= 0 || ms >= duration) return to;
    if (ms <= 0) return from;
    // Normalised so the last frame lands on `to` (#405: without it the spring stopped 0.1% short and the end jumped).
    const p = springProgress((ms / duration) * SPRING_SETTLE_S) / SPRING_SETTLE_P;
    const q = Math.min(1, Math.max(0, p));
    const zoom = clampCameraZoom(Math.exp(l0 + (l1 - l0) * p - dip * 4 * q * (1 - q)));
    const cx = c0.x + (c1.x - c0.x) * p;
    const cy = c0.y + (c1.y - c0.y) * p;
    return { zoom, x: vw / 2 - cx * zoom, y: vh / 2 - cy * zoom };
  };
  return { from, to, duration, at };
}

export interface FlightClock {
  now: () => number;
  frame: (cb: () => void) => number;
  cancel: (id: number) => void;
}

/**
 * Plays `flight`, calling `apply` with the camera once per frame, and the target at the end. Returns `stop`, which
 * any input calls: the camera stays where the flight had got to (SH-2, "any input stops a flight where it is").
 */
export function runFlight(flight: Flight, apply: (c: Camera) => void, clock: FlightClock, onEnd?: () => void): () => void {
  const start = clock.now();
  let id = 0;
  let live = true;
  const tick = () => {
    if (!live) return;
    const t = clock.now() - start;
    apply(flight.at(t));
    if (t >= flight.duration) {
      live = false;
      onEnd?.();
      return;
    }
    id = clock.frame(tick);
  };
  tick();
  return () => {
    if (!live) return;
    live = false;
    clock.cancel(id);
    onEnd?.();
  };
}

// ---- Per person, per project (SH-2 "Restore"; never in the shared document) ----

const CAMERA_KEY = "inspa.editor.camera:";

function storageOr(storage?: Pick<Storage, "getItem" | "setItem"> | null): Pick<Storage, "getItem" | "setItem"> | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** The camera this person left `project` at, or null (never opened here, storage blocked, or a bad value). */
export function loadCamera(project: string, storage?: Pick<Storage, "getItem" | "setItem"> | null): Camera | null {
  try {
    const raw = storageOr(storage)?.getItem(CAMERA_KEY + project);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<Camera> | null;
    if (!v || typeof v !== "object") return null;
    const { x, y, zoom } = v;
    if (typeof x !== "number" || typeof y !== "number" || typeof zoom !== "number") return null;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(zoom)) return null;
    if (zoom < CAMERA_MIN_ZOOM || zoom > CAMERA_MAX_ZOOM) return null;
    return { x, y, zoom };
  } catch {
    return null;
  }
}

/** Whether this browser holds a camera for `project` or one of its designs (`project/design`); for any while it is null. */
export function hasSavedCamera(project: string | null, storage?: Pick<Storage, "key" | "length"> | null): boolean {
  try {
    const s = storage === undefined ? window.localStorage : storage;
    const own = CAMERA_KEY + (project ?? "");
    for (let i = 0; s && i < s.length; i++) {
      const key = s.key(i);
      if (key && (project === null ? key.startsWith(own) : key === own || key.startsWith(`${own}/`))) return true;
    }
  } catch {
    // Storage blocked: nothing was ever saved.
  }
  return false;
}

/** Saves this person's camera for `project` in this browser's storage. Best effort: a blocked storage is ignored. */
export function saveCamera(project: string, cam: Camera, storage?: Pick<Storage, "getItem" | "setItem"> | null): void {
  try {
    if (!Number.isFinite(cam.x) || !Number.isFinite(cam.y) || !Number.isFinite(cam.zoom)) return;
    storageOr(storage)?.setItem(CAMERA_KEY + project, JSON.stringify({ x: cam.x, y: cam.y, zoom: cam.zoom }));
  } catch {
    // Private window or storage full: the camera just isn't restored next time.
  }
}
