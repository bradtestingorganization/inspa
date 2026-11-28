/**
 * Load perf: which screens' live frames the canvas starts next, how many at once, and when the canvas is useful.
 *
 * Every screen still runs a live frame for as long as the canvas is open (preload, Canvas.tsx `started`; a frame is
 * never unmounted or reloaded by a pan or a zoom). What this decides is the order and the pace:
 *   - screens in view first, nearest the middle of the view first, then the rest (nearest first);
 *   - while the camera moves (a pan, a zoom, a flight), only screens in view start: the rest wait until it rests, so a
 *     gesture never competes with frames booting off screen;
 *   - as many at once as the machine can take: half its cores (2 to 8), one fewer when frames load slowly (the dev
 *     server or the machine is struggling), two more when they load fast.
 */
import type { Camera, Screen } from "./canvasModel.js";

/** Fewest frames loading at once. */
export const MIN_LOADING = 2;
/** Most frames loading at once. */
export const MAX_LOADING_CAP = 8;
/** A frame that takes longer than this to load (the median of the last few) means slow down, in ms. */
export const SLOW_FRAME_MS = 3000;
/** Frames loading faster than this (the median of the last few) means speed up, in ms. */
export const FAST_FRAME_MS = 1000;

function median(xs: readonly number[]): number {
  const v = [...xs].sort((a, b) => a - b);
  return v[Math.floor((v.length - 1) / 2)] ?? 0;
}

/**
 * How many frames load at once: half of `cores` (navigator.hardwareConcurrency; 4 when unknown), adjusted by how long
 * the last frames took to load (`recentMs`, oldest first; only the last six count, and only once there are three).
 */
export function loadConcurrency(cores: number | undefined, recentMs: readonly number[] = []): number {
  const c = typeof cores === "number" && Number.isFinite(cores) && cores > 0 ? cores : 4;
  let n = Math.round(c / 2);
  if (recentMs.length >= 3) {
    const m = median(recentMs.slice(-6));
    if (m > SLOW_FRAME_MS) n -= 1;
    else if (m < FAST_FRAME_MS) n += 2;
  }
  return Math.max(MIN_LOADING, Math.min(MAX_LOADING_CAP, n));
}

/** `s` is at least partly in the view (`vw` × `vh` px, the camera `cam`), widened by `margin` px on every side. */
export function inView(s: Pick<Screen, "x" | "y" | "w" | "h">, cam: Camera, vw: number, vh: number, margin = 0): boolean {
  const left = cam.x + s.x * cam.zoom;
  const top = cam.y + s.y * cam.zoom;
  return left + s.w * cam.zoom > -margin && top + s.h * cam.zoom > -margin && left < vw + margin && top < vh + margin;
}

export interface NextFramesOptions {
  /** Frames loading at once (loadConcurrency). */
  max: number;
  /** The camera is moving: only screens in view start. */
  moving?: boolean;
}

/**
 * The screens whose frames start now: of `want` not yet `started`, as many as `max` leaves free beside the `loading`
 * ones; in view first, each group nearest the middle of the view first (in canvas units, so the order is the same at
 * every zoom). While `moving`, screens out of view wait.
 */
export function nextFrames(want: readonly Screen[], started: ReadonlySet<string>, loading: number, cam: Camera, vw: number, vh: number, { max, moving = false }: NextFramesOptions): string[] {
  const free = max - loading;
  if (free <= 0) return [];
  const w = Math.max(0, vw);
  const h = Math.max(0, vh);
  const cx = (w / 2 - cam.x) / cam.zoom;
  const cy = (h / 2 - cam.y) / cam.zoom;
  // A canvas not measured yet (0 × 0) has no view: everything is as near as its distance says.
  const sized = w > 0 && h > 0;
  return want
    .filter((s) => !started.has(s.id))
    .map((s) => ({ id: s.id, seen: !sized || inView(s, cam, w, h), d: Math.hypot(s.x + s.w / 2 - cx, s.y + s.h / 2 - cy) }))
    .filter((k) => !moving || k.seen)
    .sort((a, b) => (a.seen === b.seen ? a.d - b.d : a.seen ? -1 : 1))
    .slice(0, free)
    .map((k) => k.id);
}

/**
 * The canvas is useful (its loading screen can go): every screen shows the app, its live frame loaded (`live`) or
 * its kept screenshot shown (`shot`) while the frame loads under it.
 */
export function canvasUseful(ids: readonly string[], live: (id: string) => boolean, shot: (id: string) => boolean): boolean {
  return ids.every((id) => live(id) || shot(id));
}
