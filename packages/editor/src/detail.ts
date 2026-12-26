/**
 * The canvas's level of detail at run time (SH-3): runs lod.ts's `planDetail` from store subscriptions, never from a
 * React render (docs/polish.md: the camera is written outside React). A wheel event moves the camera; at most once per
 * animation frame the plan is worked out again, and only the frames whose detail changed hear about it, so a pan or a
 * zoom renders nothing in React until a frame crosses a tier.
 *
 * It also keeps the clock the 10 s keep-alive runs on (when each live frame was last wanted) and wakes itself when a
 * kept frame's time runs out. The picked screen goes live with up to four of the screens it links to
 * warm; a screen open alone (the view's `focusedFrame`) is the only one that runs.
 *
 * A frame goes live only once the camera is still (E03 › Done when: no task over 50 ms during any camera move). Mounting
 * an app's iframe, its layout and its skeleton timer cost 50 to 90 ms under load (#933), so while the camera moves (a
 * flight, a wheel, a drag) a frame that the plan wants live keeps its snapshot (or block) until the camera has been
 * still for STILL_MS, then goes live with the usual crossfade. Frames already live stay live. A new selection counts
 * as a move: a row's click selects first and its flight writes the camera from the next frame on, and the selected
 * frame must not mount in between.
 */
import type { DocStore, Frame } from "./doc.js";
import { planDetail, type Detail, type LodFrame } from "./lod.js";
import type { SnapshotSource } from "./snapshots.js";
import type { ViewStore } from "./view.js";

export interface DetailStore {
  /** A frame's detail now ("block" for a frame it does not know). */
  get(frameId: string): Detail;
  /** Calls `listener` when `frameId`'s detail changes. Returns the unsubscribe. */
  subscribe(frameId: string, listener: () => void): () => void;
  /** The window's size in screen px (the canvas element's), on mount and on every resize. */
  resize(vw: number, vh: number): void;
  /** Works the plan out now instead of on the next frame (tests, and a mount that must not wait a frame). */
  flush(): void;
  /**
   * Starts following the camera, the document and the snapshots. Returns the stop, which also drops every timer; a
   * store can be connected again after it (React runs effects twice in development).
   */
  connect(): () => void;
}

/** How long the camera must be still before a frame goes live, in ms (a few frames: a flight writes the camera on every one). */
export const STILL_MS = 100;

export interface DetailClock {
  now: () => number;
  /** Schedules `cb` before the next paint (requestAnimationFrame). */
  frame: (cb: () => void) => number;
  cancelFrame: (id: number) => void;
  /** Schedules `cb` in `ms` (setTimeout). */
  later: (cb: () => void, ms: number) => unknown;
  cancelLater: (id: unknown) => void;
}

export const BROWSER_CLOCK: DetailClock = {
  now: () => performance.now(),
  frame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (id) => cancelAnimationFrame(id),
  later: (cb, ms) => setTimeout(cb, ms),
  cancelLater: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

export interface DetailOptions {
  view: ViewStore;
  doc: DocStore;
  snapshots: SnapshotSource;
  clock?: DetailClock;
  /** The window's size until the first `resize`. */
  vw?: number;
  vh?: number;
}

function lodFrame(f: Frame, snapshots: SnapshotSource): LodFrame {
  return { id: f.id, x: f.x, y: f.y, w: f.w, h: f.h, runnable: !f.draft && !!f.src, snapshot: !f.draft && snapshots.get(f.id) !== null, draft: !!f.draft };
}

export function createDetailStore({ view, doc, snapshots, clock = BROWSER_CLOCK, vw = 0, vh = 0 }: DetailOptions): DetailStore {
  let size = { vw, vh };
  let current = new Map<string, Detail>();
  const seen = new Map<string, number>();
  const listeners = new Map<string, Set<() => void>>();
  let raf = 0;
  let wake: unknown = null;
  let connected = false;
  // When a plan last saw the camera moved (or the selection changed) since the plan before it: promotions to live
  // wait until STILL_MS after that. Seen at plan time, not when the camera is written, so a flight's slow frame
  // (longer than STILL_MS, under load) still counts as moving: each of its frames writes the camera again.
  let movedAt = -Infinity;
  let plannedCamera = view.getState().camera;
  let plannedSelected = view.getState().selected;

  const plan = () => {
    raf = 0;
    const now = clock.now();
    const { frames, arrows } = doc.getState();
    const lods = frames.map((f) => lodFrame(f, snapshots));
    const camera = view.getState().camera;
    const { selected, focusedFrame, dropping } = view.getState();
    if (camera !== plannedCamera || selected !== plannedSelected) movedAt = now;
    plannedCamera = camera;
    plannedSelected = selected;
    const next = planDetail({
      frames: lods,
      arrows,
      camera,
      vw: size.vw,
      vh: size.vh,
      // The selected screen is live at any zoom (the panels ask its page for layers, checks and tokens), as an open page is,
      // and one a component is held over.
      focused: focusedFrame ?? dropping ?? selected,
      alone: focusedFrame !== null,
      seen,
      now,
    });
    for (const id of next.wanted) seen.set(id, now);
    for (const id of [...seen.keys()]) if (!next.detail.has(id)) seen.delete(id);
    const before = current;
    // The camera is moving: a frame that is not live yet stays as it would be without the promotion.
    const stillAt = movedAt + STILL_MS;
    let held = false;
    if (now < stillAt) {
      const snapshot = new Set(lods.filter((f) => f.snapshot).map((f) => f.id));
      for (const [id, d] of next.detail) {
        if (d !== "live" || before.get(id) === "live") continue;
        next.detail.set(id, snapshot.has(id) ? "snapshot" : "block");
        held = true;
      }
    }
    const wakeAt = held ? Math.min(stillAt, next.wakeAt ?? Infinity) : next.wakeAt;
    if (wake !== null) clock.cancelLater(wake);
    wake = wakeAt === null || !connected ? null : clock.later(woken, Math.max(0, wakeAt - now));
    current = next.detail;
    for (const [id, d] of current) if (before.get(id) !== d) tell(id);
    for (const id of before.keys()) if (!current.has(id)) tell(id);
  };
  const tell = (id: string) => {
    for (const l of [...(listeners.get(id) ?? [])]) l();
  };
  const schedule = () => {
    if (!raf && connected) raf = clock.frame(plan);
  };
  // A kept frame's 10 s ran out.
  const woken = () => {
    wake = null;
    schedule();
  };
  // The first plan, so the first render already has every frame's detail.
  plan();

  return {
    get: (id) => current.get(id) ?? "block",
    subscribe(id, listener) {
      let set = listeners.get(id);
      if (!set) listeners.set(id, (set = new Set()));
      set.add(listener);
      return () => {
        set.delete(listener);
        if (!set.size) listeners.delete(id);
      };
    },
    resize(w, h) {
      if (w === size.vw && h === size.vh) return;
      size = { vw: w, vh: h };
      schedule();
    },
    flush() {
      if (raf) clock.cancelFrame(raf);
      plan();
    },
    connect() {
      connected = true;
      let lastCamera = view.getState().camera;
      let lastSelected = view.getState().selected;
      let lastFocused = view.getState().focusedFrame;
      let lastDropping = view.getState().dropping;
      const offView = view.subscribe((s) => {
        if (s.selected !== lastSelected || s.focusedFrame !== lastFocused || s.dropping !== lastDropping) {
          lastSelected = s.selected;
          lastFocused = s.focusedFrame;
          lastDropping = s.dropping;
          schedule();
        }
        if (s.camera === lastCamera) return;
        lastCamera = s.camera;
        schedule();
      });
      let lastFrames = doc.getState().frames;
      let lastArrows = doc.getState().arrows;
      const offDoc = doc.subscribe((s) => {
        if (s.frames === lastFrames && s.arrows === lastArrows) return;
        lastFrames = s.frames;
        lastArrows = s.arrows;
        schedule();
      });
      // A frame's first tile can lift it from a block to a snapshot.
      const offSnapshots = snapshots.subscribe(() => schedule());
      // Whatever changed before connecting.
      plan();
      return () => {
        connected = false;
        offView();
        offDoc();
        offSnapshots();
        if (raf) clock.cancelFrame(raf);
        if (wake !== null) clock.cancelLater(wake);
        raf = 0;
        wake = null;
      };
    },
  };
}
