/**
 * The frames' snapshot tiles from the daemon's `GET /api/canvas/shot` (what classic CanvasShot.tsx shows under a
 * zoomed-out or off-screen frame). `get` answers at once with the URL for the frame's route (with its data state),
 * size and theme; an <img> that cannot load hides itself (FrameBody). A hot reload in any frame bumps the cache key
 * and tells every listener, so tiles are re-shot after an edit. A frame's first `inspa:ready` is its first load, not a
 * reload (#1925): it bumps nothing, so a cold open keeps asking for the s-0 shots the daemon already warmed. Once the
 * frames have said ready (and gone quiet for RELOAD_TILE_DELAY_MS) they are no longer loading, so the boot window ends
 * there instead of at BOOT_MS: every tile is asked once more, same s-0 key, without `cache=only` (the second chance the
 * old s-1 bump gave a tile that 404'd while the daemon was still warming it). The hidden page-scan frame's messages
 * (`ignoreFrameWindow`) are not a tile's frame at all: they bump nothing and do not end the boot window.
 */
import type { DocStore, FramesStore, SnapshotSource } from "@inspa/editor";
import { isIgnoredFrameWindow } from "../api/source-rev.js";
import { canvasShotPath, SHOT_BOOT } from "../CanvasShot.js";
import { HOT_UPDATE_MESSAGE } from "../protocol.js";
import { isReloadMessage } from "../reload-seen.js";

export const RELOAD_TILE_DELAY_MS = 800;
/** How long the canvas is booting its frames: shots are asked for kept-only until then. */
export const BOOT_MS = 5000;

export function createDaemonSnapshots(doc: DocStore, frames?: FramesStore, base = ""): SnapshotSource & { dispose(): void } {
  const listeners = new Set<(id: string) => void>();
  let n = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The frames (their windows) that have said `inspa:ready` once: only a later one from the same frame is a reload.
  const loaded = new WeakSet<object>();
  const NO_SOURCE = {};
  let firstLoad: ReturnType<typeof setTimeout> | undefined;
  const onMessage = (e: MessageEvent) => {
    // The hidden frame that scans the app's pages for links (hostPages.ts) says ready on every page it visits: none of
    // that is a tile's frame loading or reloading, so it bumps nothing (it re-asked every tile per scanned page).
    if (!isReloadMessage(e.data) || isIgnoredFrameWindow(e.source)) return;
    if ((e.data as { type?: unknown }).type !== HOT_UPDATE_MESSAGE) {
      const from = (e.source as object | null) ?? NO_SOURCE;
      if (!loaded.has(from)) {
        loaded.add(from);
        if (!booted) {
          clearTimeout(firstLoad);
          firstLoad = setTimeout(endBoot, RELOAD_TILE_DELAY_MS);
        }
        return;
      }
    }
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
  function endBoot() {
    if (booted) return;
    booted = true;
    clearTimeout(boot);
    clearTimeout(firstLoad);
    for (const f of doc.getState().frames) for (const l of [...listeners]) l(f.id);
  }
  const boot = setTimeout(endBoot, BOOT_MS);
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
      return canvasShotPath(base, { route, w: f.w, h: f.h, theme: t === "light" || t === "dark" ? t : null, v: `${SHOT_BOOT}-${n}`, cachedOnly: !booted });
    },
    subscribe(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    dispose() {
      clearTimeout(timer);
      clearTimeout(boot);
      clearTimeout(firstLoad);
      globalThis.removeEventListener?.("message", onMessage);
    },
  };
}
