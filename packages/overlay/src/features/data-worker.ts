/**
 * The data service worker's registration (DA-1, master doc › Architecture 3 · Data without a backend).
 *
 * The daemon puts the worker's URL (with its session token) in `window.__INSPA__.dataWorker` only when the project has
 * fixtures in the new layout. The overlay registers it, with scope `/` (the proxy's own origin: the frame's, never the
 * user's dev server), only when it runs inside a frame (`window.parent !== window`); a page opened directly gets no
 * worker. The worker answers the frame's fetch and XHR from the fixtures; it reads the frame's state from this page's
 * URL (`__inspa_state`), so nothing is posted to it.
 *
 * First load: the page's first requests go out before the worker is active, so once it controls the page
 * (`clients.claim()` in the worker) the frame reloads once. The reload is guarded by the navigation type: a page that
 * is already the result of a reload never reloads for this again, so the worst case is one extra load, never a loop.
 * An older browser or a refused registration changes nothing: the frame behaves as it did without the worker.
 */
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";

export function installDataWorker({ win }: OverlayContext): OverlayFeature {
  const url = (win as unknown as { __INSPA__?: { dataWorker?: unknown } }).__INSPA__?.dataWorker;
  const sw = win.navigator?.serviceWorker;
  if (typeof url !== "string" || !sw || win.parent === win) return {};
  const reloaded = (win.performance?.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";
  const controlled = !!sw.controller;
  void sw
    .register(url, { scope: "/" })
    .then(() => sw.ready)
    .then(() => {
      if (!controlled && !reloaded) win.location.reload();
    })
    .catch(() => {});
  return {};
}
