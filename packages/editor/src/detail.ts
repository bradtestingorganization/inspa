/**
 * The canvas's level of detail at run time (SH-3): runs lod.ts's `planDetail` from store subscriptions, never from a
 * React render (docs/polish.md: the camera is written outside React). A wheel event moves the camera; at most once per
 * animation frame the plan is worked out again, and only the frames whose detail changed hear about it, so a pan or a
 * zoom renders nothing in React until a frame crosses a tier.
 *
 * It also keeps the clock the 10 s keep-alive runs on (when each live frame was last wanted) and wakes itself when a
 * kept frame's time runs out. Focus (F) is set from outside with `focus`: the focused screen goes live with up to four
 * of the screens it links to warm.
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
  /** Focus a screen (F), or none with null. */
  focus(frameId: string | null): void;
  focused(): string | null;
  /** Works the plan out now instead of on the next frame (tests, and a mount that must not wait a frame). */
  flush(): void;
  /**
   * Starts following the camera, the document and the snapshots. Returns the stop, which also drops every timer; a
   * store can be connected again after it (React runs effects twice in development).
   */
  connect(): () => void;
}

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
  let focused: string | null = null;
  let current = new Map<string, Detail>();
  const seen = new Map<string, number>();
  const listeners = new Map<string, Set<() => void>>();
  let raf = 0;
  let wake: unknown = null;
  let connected = false;

  const plan = () => {
    raf = 0;
    const now = clock.now();
    const { frames, arrows } = doc.getState();
    const next = planDetail({
      frames: frames.map((f) => lodFrame(f, snapshots)),
      arrows,
      camera: view.getState().camera,
      vw: size.vw,
      vh: size.vh,
      // The selected screen is live at any zoom (the panels ask its page for layers, checks and tokens), as F's is.
      focused: focused ?? view.getState().selected,
      seen,
      now,
    });
    for (const id of next.wanted) seen.set(id, now);
    for (const id of [...seen.keys()]) if (!next.detail.has(id)) seen.delete(id);
    if (wake !== null) clock.cancelLater(wake);
    wake = next.wakeAt === null || !connected ? null : clock.later(woken, Math.max(0, next.wakeAt - now));
    const before = current;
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
    focus(id) {
      if (id === focused) return;
      focused = id;
      schedule();
    },
    focused: () => focused,
    flush() {
      if (raf) clock.cancelFrame(raf);
      plan();
    },
    connect() {
      connected = true;
      let lastCamera = view.getState().camera;
      let lastSelected = view.getState().selected;
      const offView = view.subscribe((s) => {
        if (s.selected !== lastSelected) {
          lastSelected = s.selected;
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
