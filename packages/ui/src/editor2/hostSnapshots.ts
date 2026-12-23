/**
 * The frames' pictures from the daemon's `GET /api/canvas/shot`. Every frame's picture is fetched as soon as the frame
 * is on the canvas, a few at a time (the daemon holds a request until its picture is taken, and a browser has six
 * connections to it), and `get` hands it out once it is here, so a frame never points at a picture still being taken.
 * A hot reload in any frame, or `refresh` (the history moved: with every page a picture, no frame is there to report
 * one), asks for every picture again; the old one stays until the new one is in. A frame's first
 * `inspa:ready` is its first load, not a reload (#1925). The hidden page-scan frame's messages (`ignoreFrameWindow`)
 * are not a tile's frame at all.
 */
import type { DocStore, FramesStore, SnapshotSource } from "@inspa/editor";
import { isIgnoredFrameWindow } from "../api/source-rev.js";
import { canvasShotPath, SHOT_BOOT } from "../CanvasShot.js";
import { HOT_UPDATE_MESSAGE } from "../protocol.js";
import { isReloadMessage } from "../reload-seen.js";

export const RELOAD_TILE_DELAY_MS = 800;
/** Pictures asked for at once: a held request takes one of the six connections, and the editor asks a lot else as it opens. */
export const MAX_ASKED = 3;
/** A picture that failed is asked for again after this long, MAX_TRIES times in all (the app may still be starting). */
export const RETRY_MS = 2000;
export const MAX_TRIES = 5;

export function createDaemonSnapshots(doc: DocStore, frames?: FramesStore, base = ""): SnapshotSource & { refresh(): void; dispose(): void } {
  const listeners = new Set<(id: string) => void>();
  const tell = (id: string) => [...listeners].forEach((l) => l(id));
  /** By frame id: the picture it has, and the address it came from. */
  const shown = new Map<string, { path: string; url: string }>();
  const tries = new Map<string, { path: string; n: number }>();
  const asking = new Set<string>();
  const gone = new AbortController();
  let reloads = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** Where frame `id`'s picture is now, or null for a frame with no page (a draft, a route that needs an example). */
  const pathOf = (id: string): string | null => {
    const f = doc.getState().frames.find((x) => x.id === id);
    if (!f || f.draft || !f.src) return null;
    const u = new URL(f.src, globalThis.location?.href);
    const t = frames?.getState().frames[id]?.theme;
    const option = id === "option-now" ? undefined : /^option-([^~]+)/.exec(id)?.[1];
    return canvasShotPath(base, {
      route: u.pathname + u.search,
      ...(option ? { option } : {}),
      w: f.w,
      h: f.h,
      theme: t === "light" || t === "dark" ? t : null,
      v: `${SHOT_BOOT}-${reloads}`,
    });
  };
  const drop = (url: string) => setTimeout(() => URL.revokeObjectURL(url), 5000); // an <img> may still be fading out on it
  const ask = async (id: string, path: string) => {
    asking.add(id);
    try {
      const r = await fetch(path, { signal: gone.signal });
      if (!r.ok) throw new Error(`${r.status}`);
      const url = URL.createObjectURL(await r.blob());
      const was = shown.get(id);
      shown.set(id, { path, url });
      tries.delete(id);
      if (was) drop(was.url);
    } catch {
      const t = tries.get(id);
      tries.set(id, { path, n: (t?.path === path ? t.n : 0) + 1 });
      if (!gone.signal.aborted) await new Promise((r) => setTimeout(r, RETRY_MS));
    }
    asking.delete(id);
    if (gone.signal.aborted) return;
    tell(id);
    next();
  };
  const next = () => {
    const ids = doc.getState().frames.map((f) => f.id);
    for (const [id, s] of shown)
      if (!ids.includes(id)) {
        shown.delete(id);
        drop(s.url);
      }
    for (const id of ids) {
      if (asking.size >= MAX_ASKED) return;
      const path = pathOf(id);
      const t = tries.get(id);
      if (!path || asking.has(id) || shown.get(id)?.path === path || (t?.path === path && t.n >= MAX_TRIES)) continue;
      void ask(id, path);
    }
  };

  const refresh = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      reloads++;
      next();
    }, RELOAD_TILE_DELAY_MS);
  };
  const loaded = new WeakSet<object>();
  const NO_SOURCE = {};
  const onMessage = (e: MessageEvent) => {
    if (!isReloadMessage(e.data) || isIgnoredFrameWindow(e.source)) return;
    if ((e.data as { type?: unknown }).type !== HOT_UPDATE_MESSAGE) {
      const from = (e.source as object | null) ?? NO_SOURCE;
      if (!loaded.has(from)) return void loaded.add(from);
    }
    refresh();
  };
  /** Set once somebody listens: a source nobody draws from asks for nothing. */
  let stops: Array<(() => void) | undefined> | undefined;
  return {
    get: (id) => shown.get(id)?.url ?? null,
    failed: (id) => !shown.has(id) && (tries.get(id)?.n ?? 0) >= MAX_TRIES,
    subscribe(l) {
      listeners.add(l);
      if (!stops) {
        globalThis.addEventListener?.("message", onMessage);
        stops = [doc.subscribe(next), frames?.subscribe(next)];
        next();
      }
      return () => void listeners.delete(l);
    },
    refresh,
    dispose() {
      gone.abort();
      clearTimeout(timer);
      stops?.forEach((stop) => stop?.());
      globalThis.removeEventListener?.("message", onMessage);
      for (const s of shown.values()) URL.revokeObjectURL(s.url);
      shown.clear();
    },
  };
}
