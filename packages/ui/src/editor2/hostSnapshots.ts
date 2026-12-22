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
 *
 * A shot not taken yet is answered only once it is taken, and the browser opens six connections to the daemon: an <img>
 * per screen held them all for up to a minute, with every other request of the editor behind them. So an <img> only gets
 * the URL of a shot that is already taken; until then `take` asks for the ones on show, SHOTS_AT_ONCE at a time.
 */
import type { DocStore, FramesStore, SnapshotSource } from "@inspa/editor";
import { isIgnoredFrameWindow } from "../api/source-rev.js";
import { canvasShotPath, SHOT_BOOT } from "../CanvasShot.js";
import { HOT_UPDATE_MESSAGE } from "../protocol.js";
import { isReloadMessage } from "../reload-seen.js";

export const RELOAD_TILE_DELAY_MS = 800;
/** How long the canvas is booting its frames: shots are asked for kept-only until then. */
export const BOOT_MS = 5000;
/** How many shots may be waited for at once: what the daemon takes at a time (canvas-shot-api.ts `concurrency`). */
export const SHOTS_AT_ONCE = 2;

/** What a shot's URL is a picture of: all of it but its version. */
const pictureOf = (url: string) => url.replace(/&(v|cache)=[^&]*/g, "");

export function createDaemonSnapshots(doc: DocStore, frames?: FramesStore, base = ""): SnapshotSource & { dispose(): void } {
  const listeners = new Set<(id: string) => void>();
  let n = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The frames (their windows) that have said `inspa:ready` once: only a later one from the same frame is a reload.
  const loaded = new WeakSet<object>();
  const NO_SOURCE = {};
  let firstLoad: ReturnType<typeof setTimeout> | undefined;
  const tell = (id: string) => {
    for (const l of [...listeners]) l(id);
  };
  /** Each frame's newest shot that was answered. */
  const taken = new Map<string, string>();
  const taking = new Set<string>();
  /** Ask for the next shots of the frames whose tile is on show. */
  function take() {
    if (!booted || disposed) return;
    const shown = new Set(Array.from(document.images, (img) => img.getAttribute("src")));
    for (const { id } of doc.getState().frames) {
      if (taking.size >= SHOTS_AT_ONCE) return;
      const url = shot(id);
      if (!url || taken.get(id) === url || taking.has(id) || !shown.has(get(id))) continue;
      taking.add(id);
      void fetch(url)
        .then((res) => res.arrayBuffer())
        .catch(() => undefined) // its <img> hides itself
        .then(() => {
          taking.delete(id);
          taken.set(id, url);
          if (!disposed) tell(id);
          take();
        });
    }
  }
  // A tile coming on show loads or fails: either way its own shot may still be to take.
  const onImage = (e: Event) => {
    if (e.target instanceof HTMLImageElement && e.target.src.includes("/api/canvas/shot?")) take();
  };
  globalThis.document?.addEventListener("load", onImage, true);
  globalThis.document?.addEventListener("error", onImage, true);
  let disposed = false;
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
      for (const f of doc.getState().frames) tell(f.id);
      take();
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
    for (const f of doc.getState().frames) tell(f.id);
    take();
  }
  const boot = setTimeout(endBoot, BOOT_MS);
  /** The frame's shot as its app is now, or with `cachedOnly` only if the daemon has it. */
  function shot(id: string, cachedOnly = false): string | null {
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
    return canvasShotPath(base, { route, w: f.w, h: f.h, theme: t === "light" || t === "dark" ? t : null, v: `${SHOT_BOOT}-${n}`, cachedOnly });
  }
  function get(id: string): string | null {
    const kept = shot(id, true);
    const last = taken.get(id);
    // The last picture stays up while a newer one of the same page is taken, never one of another route, size or theme.
    return kept && last && pictureOf(last) === pictureOf(kept) ? last : kept;
  }
  return {
    get,
    subscribe(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    dispose() {
      disposed = true;
      globalThis.document?.removeEventListener("load", onImage, true);
      globalThis.document?.removeEventListener("error", onImage, true);
      clearTimeout(timer);
      clearTimeout(boot);
      clearTimeout(firstLoad);
      globalThis.removeEventListener?.("message", onMessage);
    },
  };
}
