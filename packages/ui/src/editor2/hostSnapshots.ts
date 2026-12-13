/**
 * The frames' snapshot tiles from the daemon's `GET /api/canvas/shot` (what classic CanvasShot.tsx shows under a
 * zoomed-out or off-screen frame). `get` answers at once with the URL for the frame's route (with its data state),
 * size and theme; an <img> that cannot load hides itself (FrameBody). A hot reload in any frame bumps the cache key
 * and tells every listener, so tiles are re-shot after an edit.
 *
 * Shots load through a small pool (#1874): at most MAX_SHOTS `/api/canvas/shot` requests are in flight at once, a
 * newer URL for a frame cancels its older one, and `get` hands out a tile only once it has loaded (the frame keeps
 * its last tile until then). Before, every frame's <img> asked at once: with 24 screens, 24–48 slow shots held all
 * six of Chrome's HTTP/1.1 connections to the daemon, so every selection read (the direct edit's `/api/text`
 * included) queued 16–30 s behind them.
 */
import type { DocStore, FramesStore, SnapshotSource } from "@inspa/editor";
import { canvasShotPath, SHOT_BOOT } from "../CanvasShot.js";
import { isReloadMessage } from "../reload-seen.js";

export const RELOAD_TILE_DELAY_MS = 800;
/** How long the canvas is booting its frames: shots are asked for kept-only until then. */
export const BOOT_MS = 5000;

/** Shots in flight at once: leaves the rest of the browser's six connections to the daemon for reads. */
export const MAX_SHOTS = 2;

/** Loads one image URL; calls `done` once; the returned function cancels it (no `done` after). */
export type ShotLoader = (url: string, done: (ok: boolean) => void) => () => void;

const imageLoader: ShotLoader = (url, done) => {
  if (typeof Image === "undefined") {
    done(true);
    return () => {};
  }
  const img = new Image();
  img.decoding = "async";
  img.onload = () => done(true);
  img.onerror = () => done(false);
  img.src = url;
  return () => {
    img.onload = null;
    img.onerror = null;
    // Clearing src aborts the request, so a superseded shot gives its connection back.
    img.removeAttribute("src");
  };
};

export function createDaemonSnapshots(
  doc: DocStore,
  frames?: FramesStore,
  base = "",
  load: ShotLoader = imageLoader,
): SnapshotSource & { dispose(): void } {
  const listeners = new Set<(id: string) => void>();
  let n = 0;
  let disposed = false;
  /** The last tile that loaded, per frame: what `get` hands out. */
  const shown = new Map<string, string>();
  /** The newest URL asked for, per frame, not loaded yet. */
  const wanted = new Map<string, string>();
  const queue: string[] = [];
  const inflight = new Map<string, { url: string; cancel: () => void }>();
  /** URLs that failed (a kept-only 404 during boot, a broken route): not asked again. */
  const failed = new Set<string>();
  const pump = () => {
    while (!disposed && inflight.size < MAX_SHOTS && queue.length) {
      const id = queue.shift()!;
      const url = wanted.get(id);
      if (!url) continue;
      wanted.delete(id);
      let settled = false;
      const entry = {
        url,
        cancel: () => {},
      };
      inflight.set(id, entry);
      entry.cancel = load(url, (ok) => {
        if (settled || disposed) return;
        settled = true;
        if (inflight.get(id) === entry) inflight.delete(id);
        if (ok) {
          shown.set(id, url);
          for (const l of [...listeners]) l(id);
        } else failed.add(url);
        // Next tick: a loader that answers synchronously must not recurse through pump.
        queueMicrotask(pump);
      });
      if (settled) entry.cancel = () => {};
    }
  };
  const want = (id: string, url: string) => {
    if (failed.has(url)) return;
    const cur = inflight.get(id);
    if (cur?.url === url) return;
    if (cur) {
      // A newer shot (hot reload, theme, size) supersedes this one: cancel it and free its connection.
      cur.cancel();
      inflight.delete(id);
    }
    if (wanted.get(id) === url && queue.includes(id)) return;
    wanted.set(id, url);
    if (!queue.includes(id)) queue.push(id);
    queueMicrotask(pump);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onMessage = (e: MessageEvent) => {
    if (!isReloadMessage(e.data)) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      n++;
      for (const f of doc.getState().frames) for (const l of [...listeners]) l(f.id);
    }, RELOAD_TILE_DELAY_MS);
  };
  globalThis.addEventListener?.("message", onMessage);
  // While the frames boot only a shot already kept is asked for (`cache=only`, a 404 otherwise: the headless browser
  // must not compete with the frames loading); then every frame is asked for its shot.
  let booted = false;
  const boot = setTimeout(() => {
    booted = true;
    for (const f of doc.getState().frames) for (const l of [...listeners]) l(f.id);
  }, BOOT_MS);
  return {
    get(id) {
      const f = doc.getState().frames.find((x) => x.id === id);
      if (!f || f.draft || !f.src) return null;
      let route = f.route || "/";
      try {
        const u = new URL(f.src);
        route = u.pathname + u.search;
      } catch {
        /* keep the frame's route */
      }
      const t = frames?.getState().frames[id]?.theme;
      const url = canvasShotPath(base, { route, w: f.w, h: f.h, theme: t === "light" || t === "dark" ? t : null, v: `${SHOT_BOOT}-${n}`, cachedOnly: !booted });
      const have = shown.get(id);
      if (have !== url) want(id, url);
      return have ?? null;
    },
    subscribe(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    dispose() {
      disposed = true;
      for (const x of inflight.values()) x.cancel();
      inflight.clear();
      queue.length = 0;
      clearTimeout(timer);
      clearTimeout(boot);
      globalThis.removeEventListener?.("message", onMessage);
    },
  };
}
