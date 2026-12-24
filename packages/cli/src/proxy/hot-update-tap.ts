/**
 * `inspa:hot-update` in proxy mode (FR-8, #950; master doc › E04 Frames › FR-8 Frame status).
 *
 * The overlay forgets the errors it posted when the window hears `inspa:hot-update`
 * (packages/overlay/src/features/frame-error.ts): the updated code may throw the same error again, and the daemon
 * may have cleared the crash. With the Vite plugin, its client fires that event. Behind the proxy nothing did, so a
 * page that still threw after a rebuild never posted again, and the frame read live over a blank page.
 *
 * So the early script (./react19/early.ts) also listens to the dev server's own hot-reload channel in the page and
 * fires `inspa:hot-update` on the window once per rebuild that ran new code:
 *
 * - Vite (`vite-hmr` socket): an `update`.
 * - Next's webpack socket (`/_next/webpack-hmr`) and webpack-hot-middleware's Server-Sent Events (`/__webpack_hmr`):
 *   `building`, then `built` or `sync` with no errors and a `hash` that moved from the last one without errors, on the
 *   same channel (the page's client applies an update only then).
 * - Next with Turbopack (the same socket, once it said `turbopack-connected`): a `turbopack-message` with updates,
 *   which the page applies as it comes; its `building`/`built` come for every compile and fire nothing (Next 15.5's
 *   dist/server/dev/hot-reloader-turbopack.js, dist/client/dev/hot-reloader/app/hot-reloader-app.js).
 * - Next's `serverComponentChanges` on either: the page asks the server for its Server Components again.
 * - webpack-dev-server (`/ws`, `/sockjs-node`): `invalid`, then `ok` or `warnings`, on the same socket (`still-ok`:
 *   nothing new was emitted, so nothing ran).
 *
 * It also keeps the page out of a hang in Next's webpack client. On `building` the client makes a new promise that the
 * page's own refresh waits for (`waitForWebpackRuntimeHotUpdate`), and it resolves only the last one it made. A second
 * `building` before the first update was applied leaves a refresh waiting for good: the page shows the old words until
 * it is loaded again, and never asks the server again. With several pages open the dev server builds often enough for
 * an undo to do that. So a `building` that comes before the client said the last update is in (`client-hmr-latency`,
 * sent right after it resolves) is kept from it: the promise it has then covers both builds.
 *
 * What a channel says on connect (`sync`, `ok`) has no start before it and fires nothing; a build that ended with
 * errors ran nothing. The listener is added when the socket is made, before the dev server's client adds its own,
 * so the overlay forgets before the new code runs (and throws). The wrappers are `Proxy`s of the real
 * constructors, as in ./socket.ts: `instanceof`, constants and subclasses behave as before, and a socket the page
 * makes before this runs (none: the early script runs first) is simply not heard.
 */

/** The window event the overlay hears (packages/overlay/src/style-sync.ts `HOT_UPDATE_EVENT`). */
export const HOT_UPDATE_EVENT = "inspa:hot-update";

/** The window event the overlay hears when the server is about to send the page again (packages/overlay/src/runtime-source/versions.ts `SERVER_UPDATE_EVENT`). */
export const SERVER_UPDATE_EVENT = "inspa:server-update";

/** The classic-script source that installs {@link tapHotUpdates} in a page served by the proxy. */
export function hotUpdateTapSource(): string {
  return `;(${tapHotUpdates.toString()})(window, ${JSON.stringify(HOT_UPDATE_EVENT)}, ${JSON.stringify(SERVER_UPDATE_EVENT)});\n`;
}

/**
 * Runs in the page (as source text: nothing outside its body may be used). Wraps `WebSocket` and `EventSource` so a
 * hot-reload channel's rebuilds fire `eventName` on `win`, and Next's re-renders of Server Components fire `serverEventName`.
 */
export function tapHotUpdates(win: object, eventName: string, serverEventName: string): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = win as any;
    if (w.__inspaHotUpdateTap || typeof Proxy !== "function") return;
    w.__inspaHotUpdateTap = true;
    const fire = (name = eventName): void => {
      try {
        w.dispatchEvent(new w.Event(name));
      } catch {
        /* the page goes on */
      }
    };
    /** Which dev server's channel `url` (with `protocols`) is, or null for the app's own. */
    const kindOf = (url: unknown, protocols: unknown, sse: boolean): string | null => {
      let path: string;
      try {
        path = new URL(String(url), w.location && w.location.href).pathname;
      } catch {
        return null;
      }
      if (sse) return path.indexOf("/__webpack_hmr") === 0 ? "next" : null;
      const list = Array.isArray(protocols) ? protocols : typeof protocols === "string" ? [protocols] : [];
      if (list.indexOf("vite-hmr") >= 0) return "vite";
      if (path.indexOf("/_next/webpack-hmr") === 0 || path.indexOf("/_next/hmr") === 0) return "next";
      if (path === "/ws" || path.indexOf("/sockjs-node") === 0) return "webpack";
      return null;
    };
    type Message = { data?: unknown; stopImmediatePropagation?: () => void };
    type Channel = { addEventListener?: (t: string, f: (e: Message) => void) => void; send?: (data: unknown) => void };
    const listen = (channel: Channel, kind: string): void => {
      let building = false;
      /** Next's client was told of a build and has not said yet that its update is in. */
      let applying = false;
      const send = channel.send;
      if (kind === "next" && typeof send === "function") {
        channel.send = (data) => {
          if (typeof data === "string" && data.indexOf('"client-hmr-latency"') >= 0) applying = false;
          send.call(channel, data);
        };
      }
      let turbopack = false;
      let lastHash: unknown;
      channel.addEventListener?.("message", (e) => {
        let msg: { type?: unknown; action?: unknown; errors?: unknown; hash?: unknown; data?: unknown } | null;
        try {
          msg = typeof e.data === "string" ? JSON.parse(e.data) : null;
        } catch {
          return;
        }
        if (!msg || typeof msg !== "object") return;
        if (kind === "vite") {
          if (msg.type === "update") fire();
          return;
        }
        // Next 16 names it `type`, as the others do.
        const what = kind === "next" ? (msg.action ?? msg.type) : msg.type;
        if (kind === "next" && what === "serverComponentChanges") {
          fire(serverEventName);
          if (turbopack) fire();
          return;
        }
        if (kind === "next" && what === "turbopack-connected") turbopack = true;
        if (turbopack) {
          if (what === "turbopack-message" && Array.isArray(msg.data) && msg.data.length > 0) fire();
          return;
        }
        if (what === "building" || what === "invalid") {
          building = true;
          if (kind === "next" && typeof send === "function") {
            if (applying) e.stopImmediatePropagation?.();
            applying = true;
          }
          return;
        }
        const ended = kind === "next" ? what === "built" || what === "sync" : what === "ok" || what === "still-ok" || what === "warnings" || what === "errors";
        if (!ended) return;
        const failed = kind === "next" ? Array.isArray(msg.errors) && msg.errors.length > 0 : what === "errors" || what === "still-ok";
        // The page runs a build only when it had no errors, so the hash it runs is the last one without errors.
        const hash = kind === "next" && typeof msg.hash === "string" && msg.hash ? msg.hash : undefined;
        const sameHash = hash !== undefined && hash === lastHash;
        if (hash !== undefined && !failed) lastHash = hash;
        if (!building) return;
        building = false;
        if (!failed && !sameHash) fire();
      });
    };
    const wrap = (name: string, sse: boolean): void => {
      const Native = w[name];
      if (typeof Native !== "function") return;
      const Wrapped: object = new Proxy(Native, {
        construct(target: new (...a: unknown[]) => object, args: unknown[], newTarget: new (...a: unknown[]) => object): object {
          const made = Reflect.construct(target, args, newTarget === Wrapped ? target : newTarget);
          try {
            const kind = kindOf(args[0], args[1], sse);
            if (kind) listen(made as Parameters<typeof listen>[0], kind);
          } catch {
            /* the socket works as the page asked */
          }
          return made;
        },
      });
      w[name] = Wrapped;
    };
    wrap("WebSocket", false);
    wrap("EventSource", true);
  } catch {
    // no event: the overlay keeps its errors until the page loads again
  }
}
