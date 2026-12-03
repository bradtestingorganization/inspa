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
import type { DataDirtyFile, DataGap } from "@inspa/protocol";
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";
import { PROTOCOL_VERSION } from "../protocol.js";

/** The worker's message and the list's cap: `GAP_EVENT` and `GAPS_MAX` of `@inspa/protocol`, copied (the overlay imports no protocol runtime; a test keeps them equal). */
export const GAP_EVENT = "inspa:data-gap";
export const GAPS_MAX = 50;
/** DA-7: the worker's report of a write, and the page's Reset and Slow messages to it: `WRITE_EVENT`, `RESET_EVENT`, `SLOW_EVENT` of `@inspa/data`, copied (a test keeps them equal). */
export const WRITE_EVENT = "inspa:data-write";
export const RESET_EVENT = "inspa:data-reset";
export const SLOW_EVENT = "inspa:data-slow";
const SLOW_KEY = "inspa:data-slow";
const FILES_MAX = 50;
/** How often a page waits for the editor's hello before it posts its gaps, and for how long in all. */
const WAIT_MS = 250;
const WAIT_MAX_MS = 30_000;

export function installDataWorker(ctx: OverlayContext): OverlayFeature {
  const { win } = ctx;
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

  // DA-6: the worker posts each call no fixture answered to this page; the editor hears the page's whole list (a Missing
  // data chip on the frame), to the origin that said hello. A page load starts the list over.
  const gaps = new Map<string, DataGap>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waited = 0;
  const send = () => {
    timer = undefined;
    if (ctx.parentOrigin) return ctx.post({ type: "inspa:data-gaps", version: PROTOCOL_VERSION, gaps: [...gaps.values()] }, ctx.parentOrigin);
    if ((waited += WAIT_MS) < WAIT_MAX_MS) timer = setTimeout(send, WAIT_MS);
  };
  // DA-7: after a write the worker posts its page's edited collections; the editor hears them (the "Edited data" chip).
  const onMessage = (e: MessageEvent) => {
    const m = e.data as { type?: unknown; gap?: Partial<DataGap>; count?: unknown; files?: unknown } | null;
    if (m?.type === WRITE_EVENT) {
      const files = Array.isArray(m.files) ? (m.files as DataDirtyFile[]).slice(0, FILES_MAX) : [];
      if (ctx.parentOrigin && typeof m.count === "number")
        ctx.post({ type: "inspa:data-dirty", version: PROTOCOL_VERSION, count: m.count, files }, ctx.parentOrigin);
      return;
    }
    const g = m?.gap;
    if (m?.type !== GAP_EVENT || !g || typeof g.key !== "string" || gaps.has(g.key) || gaps.size >= GAPS_MAX) return;
    gaps.set(g.key, {
      key: g.key,
      method: String(g.method ?? "GET"),
      path: String(g.path ?? ""),
      list: g.list === true,
      ...(g.needsLive ? { needsLive: true } : {}),
    });
    waited = 0;
    if (!timer) timer = setTimeout(send, 0);
  };
  sw.addEventListener("message", onMessage);
  // Slow is kept for this page's session (a reload keeps it, a new tab does not): sessionStorage, told to the worker now.
  const store = (v?: string): string | null => {
    try {
      if (v === undefined) return win.sessionStorage.getItem(SLOW_KEY);
      if (v) win.sessionStorage.setItem(SLOW_KEY, v);
      else win.sessionStorage.removeItem(SLOW_KEY);
    } catch {
      // No storage: Slow lasts only until the next load.
    }
    return null;
  };
  const tell = (message: object) => sw.controller?.postMessage(message);
  if (store() === "1") tell({ type: SLOW_EVENT, on: true });
  return {
    onMessage: {
      "inspa:data-reset": () => tell({ type: RESET_EVENT }),
      "inspa:data-slow": (m) => {
        store(m.on ? "1" : "");
        tell({ type: SLOW_EVENT, on: m.on });
      },
    },
    dispose() {
      sw.removeEventListener("message", onMessage);
      if (timer) clearTimeout(timer);
    },
  };
}
