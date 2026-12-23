/**
 * The data service worker's registration: it answers the frame's fetch and XHR from the project's fixtures, in the
 * state its URL names (`__inspa_state`), so Data, Empty, Loading and Error show without a backend.
 *
 * The daemon puts the worker's URL (with its session token) in `window.__INSPA__.dataWorker` only when the project has
 * fixtures. Registered only inside a frame, with scope `/`: the proxy's own origin, never the user's dev server.
 *
 * The page's first requests go out before the worker is active, so once it is, the frame reloads once. A page that is
 * already the result of a reload never reloads for this again: the worst case is one extra load, never a loop.
 */
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";

/** Slow data, to the worker: `SLOW_EVENT` of `@inspa/data`, copied (the overlay bundles no other package). */
const SLOW = "inspa:data-slow";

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
    // An older browser or a refused registration changes nothing: the frame behaves as it did without the worker.
    .catch(() => {});

  // Slow is this page's own and survives its reload: kept in sessionStorage, told to the worker on each load.
  const tell = (on: boolean) => sw.controller?.postMessage({ type: SLOW, on });
  try {
    if (win.sessionStorage?.getItem(SLOW)) tell(true);
  } catch {
    // No storage: Slow lasts until the next load.
  }
  return {
    onMessage: {
      "inspa:data-slow": ({ on }) => {
        try {
          if (on) win.sessionStorage.setItem(SLOW, "1");
          else win.sessionStorage.removeItem(SLOW);
        } catch {
          // as above
        }
        tell(on);
      },
    },
  };
}
