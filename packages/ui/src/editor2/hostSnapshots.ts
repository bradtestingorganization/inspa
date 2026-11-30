/**
 * The frames' snapshot tiles from the daemon's `GET /api/canvas/shot` (what classic CanvasShot.tsx shows under a
 * zoomed-out or off-screen frame). `get` answers at once with the URL for the frame's route (with its data state),
 * size and theme; an <img> that cannot load hides itself (FrameBody). A hot reload in any frame bumps the cache key
 * and tells every listener, so tiles are re-shot after an edit.
 */
import type { DocStore, FramesStore, SnapshotSource } from "@inspa/editor";
import { canvasShotPath, SHOT_BOOT } from "../CanvasShot.js";
import { isReloadMessage } from "../reload-seen.js";

export const RELOAD_TILE_DELAY_MS = 800;

export function createDaemonSnapshots(doc: DocStore, frames?: FramesStore, base = ""): SnapshotSource & { dispose(): void } {
  const listeners = new Set<(id: string) => void>();
  let n = 0;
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
      return canvasShotPath(base, { route, w: f.w, h: f.h, theme: t === "light" || t === "dark" ? t : null, v: `${SHOT_BOOT}-${n}` });
    },
    subscribe(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    dispose() {
      clearTimeout(timer);
      globalThis.removeEventListener?.("message", onMessage);
    },
  };
}
