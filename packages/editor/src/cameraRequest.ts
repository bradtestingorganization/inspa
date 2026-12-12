/**
 * The camera has one owner (master doc › PM-Specs-CS, CS-1): every camera move is a request of a known kind, and the
 * view store's `setCamera` takes that kind, so a move nobody asked for cannot be written without saying who asked.
 * Each move lands in a short trace (`cameraTrace`), which the test hooks read: a move without a request, or a jump
 * no request explains, is a bug a test can see.
 *
 * Rules (CS-1 States; V3-02 MO-CV-3): discovery (a screen found mid-session) and reload never move the camera; a
 * panel or chrome change only pans to keep the selection clear, never zooms.
 */
import type { Camera } from "./doc.js";

export type CameraRequest =
  /** The person's own input: wheel, pinch, drag, the navigator's zoom, the minimap, Esc back from a flight. */
  | "user"
  /** A released pan coasting (V3-02 MO-CV-4). */
  | "momentum"
  /** The soft bounds easing the camera back inside the content. */
  | "bounds"
  /** Fit, ⇧1, ⇧2, ⌘0, ⌘± and the zoom buttons: the camera spring. */
  | "fit"
  /** A flight to a frame: F, a panel row, a run, the composer, Decide. */
  | "focus"
  /** A panel or the inspector changed the safe area (MO-CV-3): a pan only. */
  | "panel"
  /** The chrome changed (⌘\, a window resize): a pan only. */
  | "chrome"
  /** Following a person's pointer, or the library ghost's edge pan. */
  | "follow"
  /** The first open's fit, and that fit again while the person has not moved the camera (the pages bar came or went). */
  | "open"
  /** The person's saved camera for this project, put back on open. */
  | "restore";

/** Kinds that may pan the camera but never change its zoom (CS-1 States). */
export const PAN_ONLY: ReadonlySet<CameraRequest> = new Set<CameraRequest>(["panel", "chrome"]);

export interface CameraMove {
  /** performance.now() (or Date.now() where there is no performance) when the move was written. */
  t: number;
  kind: CameraRequest;
  from: Camera;
  to: Camera;
}

/** How many moves the trace keeps (about 4 s of 60 fps animation). */
export const TRACE_SIZE = 240;

export interface CameraTrace {
  /** Records a move. */
  push: (m: CameraMove) => void;
  /** The moves kept, oldest first. */
  moves: () => readonly CameraMove[];
  /** Forgets every move (a test starting a fresh window). */
  clear: () => void;
}

export function createCameraTrace(size = TRACE_SIZE): CameraTrace {
  let ring: CameraMove[] = [];
  return {
    push: (m) => {
      ring.push(m);
      if (ring.length > size) ring = ring.slice(ring.length - size);
    },
    moves: () => ring,
    clear: () => {
      ring = [];
    },
  };
}

/** The largest screen-px jump of one move: how far the canvas point under the window's centre moved. */
export function moveJump(m: CameraMove, vw: number, vh: number): number {
  // A canvas point p sits on screen at p·zoom + offset; the point under the centre before the move:
  const px = (vw / 2 - m.from.x) / m.from.zoom;
  const py = (vh / 2 - m.from.y) / m.from.zoom;
  return Math.hypot(px * m.to.zoom + m.to.x - vw / 2, py * m.to.zoom + m.to.y - vh / 2);
}

/** A move that breaks the camera's rules: a pan-only kind that zoomed. */
export function breaksRule(m: CameraMove): boolean {
  return PAN_ONLY.has(m.kind) && Math.abs(m.to.zoom - m.from.zoom) > 1e-6;
}

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export { now as traceNow };

/** The test hook's name on `window`: a function returning the trace's moves, oldest first. */
export const TRACE_HOOK = "__inspaCameraTrace";

/**
 * Puts the camera trace on `window[TRACE_HOOK]` when an automated browser drives the page (`navigator.webdriver`,
 * which Playwright sets), so the e2e can read every move with its kind; a person's browser never gets it.
 * Returns the cleanup.
 */
export function exposeCameraTrace(source: { getState: () => { cameraTrace: () => readonly CameraMove[] } }): () => void {
  if (typeof window === "undefined" || typeof navigator === "undefined" || !navigator.webdriver) return () => {};
  const w = window as unknown as Record<string, unknown>;
  const hook = () => source.getState().cameraTrace();
  w[TRACE_HOOK] = hook;
  return () => {
    if (w[TRACE_HOOK] === hook) delete w[TRACE_HOOK];
  };
}
