/**
 * Pages (#264) and the view (#187, #272): `inspa:route` when the app navigates without a
 * reload, `inspa:route-go` to navigate it, `inspa:get-view` / `inspa:watch-view` for the
 * URL and scroll (`inspa:view`), and `inspa:goto` to scroll.
 *
 * client.ts attaches `checkRoute` to popstate / hashchange and a 250 ms interval, and calls
 * `postViewIfChanged` on every overlay frame.
 */
import { addressOf, appHref } from "../app-url.js";
import type { OverlayContext } from "../context.js";
import type { MessageHandlers } from "../features.js";
import { PROTOCOL_VERSION, isAppPath } from "../protocol.js";

export type Routes = ReturnType<typeof installRoutes>;

export function installRoutes(ctx: OverlayContext) {
  const { win, post, schedule } = ctx;
  const href = () => appHref(win);

  // ── Pages (#264): tell the parent when the app navigates without a reload ──
  let lastHref = href();
  const checkRoute = () => {
    const now = href();
    if (now === lastHref) return;
    const from = lastHref;
    lastHref = now;
    // `from` lets the editor report a client-side redirect (FR-8: pushState to /login after load is a sign-in).
    post({ type: "inspa:route", version: PROTOCOL_VERSION, url: now, ...(from ? { from } : {}) });
  };
  function routeGo(data: { path?: unknown; to?: unknown; replace?: unknown }) {
    if (isAppPath(data.path)) {
      const loc = win.location;
      if (loc && href() !== loc.origin + data.path) {
        try {
          if (data.replace === true) win.history.replaceState(win.history.state, "", addressOf(win, data.path));
          else win.history.pushState(null, "", addressOf(win, data.path));
        } catch {
          return; // not same-origin after all
        }
        // Client routers re-render on popstate; pushState alone doesn't fire it.
        const Pop = (win as unknown as { PopStateEvent?: typeof PopStateEvent }).PopStateEvent;
        win.dispatchEvent(Pop ? new Pop("popstate", { state: null }) : new Event("popstate"));
      }
      checkRoute();
    } else if (data.to === "back") win.history.back();
    else if (data.to === "forward") win.history.forward();
  }

  // Watch-view (#272): post the URL and scroll to this origin whenever they change.
  let viewOrigin: string | null = null;
  let lastView = "";
  /** Where the app is: URL, scroll, and the primary selection's box in the viewport (#1369). */
  function viewNow() {
    const selected = ctx.selected;
    const r = selected && selected.isConnected ? selected.getBoundingClientRect() : null;
    return {
      url: href(),
      scrollX: win.scrollX || 0,
      scrollY: win.scrollY || 0,
      ...(r && r.width > 0 && r.height > 0 ? { selected: { x: r.left, y: r.top, width: r.width, height: r.height } } : {}),
    };
  }

  function postViewIfChanged() {
    if (!viewOrigin) return;
    const v = viewNow();
    const s = v.selected;
    const sig = `${v.url}|${v.scrollX}|${v.scrollY}|${s ? `${s.x},${s.y},${s.width},${s.height}` : ""}`;
    if (sig === lastView) return;
    lastView = sig;
    post({ type: "inspa:view", version: PROTOCOL_VERSION, ...v }, viewOrigin);
  }

  let gotoTimer: ReturnType<typeof setTimeout> | undefined;
  /** Scroll to (x, y), retrying while the app is still rendering and the page isn't tall enough yet. */
  function goto(x: number, y: number) {
    if (gotoTimer !== undefined) clearTimeout(gotoTimer);
    gotoTimer = undefined;
    const until = Date.now() + 2000;
    const attempt = () => {
      gotoTimer = undefined;
      try {
        win.scrollTo(x, y);
      } catch {
        return; // no scrolling here (e.g. a test DOM)
      }
      const off = Math.abs((win.scrollY ?? 0) - y) > 1 || Math.abs((win.scrollX ?? 0) - x) > 1;
      if (off && Date.now() < until) gotoTimer = setTimeout(attempt, 50);
    };
    attempt();
  }

  const onMessage: MessageHandlers = {
    "inspa:goto": (data) => {
      const x = Number(data.scrollX) || 0;
      const y = Number(data.scrollY) || 0;
      goto(Math.max(0, x), Math.max(0, y));
    },
    "inspa:watch-view": (data, e) => {
      const ok = typeof e.origin === "string" && /^https?:\/\/[^/]+$/.test(e.origin);
      viewOrigin = data.on === true && ok ? e.origin : null;
      lastView = "";
      schedule();
    },
    "inspa:route-go": (data) => {
      routeGo(data);
    },
    "inspa:get-view": (_data, e) => {
      // Only the URL and scroll, which `inspa:ready` already shares; still, answer just the asker.
      const origin = typeof e.origin === "string" && /^https?:\/\/[^/]+$/.test(e.origin) ? e.origin : "*";
      post({ type: "inspa:view", version: PROTOCOL_VERSION, ...viewNow() }, origin);
    },
  };

  return {
    onMessage,
    checkRoute,
    postViewIfChanged,
    /** Someone asked for `inspa:view` on every change (`inspa:watch-view`). */
    get watchingView(): boolean {
      return !!viewOrigin;
    },
    dispose() {
      if (gotoTimer !== undefined) clearTimeout(gotoTimer);
    },
  };
}
