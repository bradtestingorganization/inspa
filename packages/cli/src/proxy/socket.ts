/**
 * Hot-reload sockets that name the dev server's own port (#1632).
 *
 * Vite and Next open their hot-reload socket on the page's own host (`location.host`), so behind the
 * proxy it goes through the proxy (./upgrade.ts). webpack-dev-server does not: its client entry is
 * compiled with a query the dev server writes when it starts
 * (`webpack-dev-server/client/index.js?protocol=ws%3A&hostname=0.0.0.0&port=8080&pathname=%2Fws`),
 * and `createSocketURL` in its client takes `location.hostname` for `0.0.0.0` but keeps the port it
 * was given: `ws://127.0.0.1:8080/ws`, straight to the dev server, whatever port the page is on. The
 * port is only left to the page when it is `0` or missing, which needs the app's config
 * (`client.webSocketURL.port: 0`) or, on Create React App, `WDS_SOCKET_PORT=0`.
 *
 * Today that still works on one machine (the dev server's port is open to the browser, and its origin
 * check lets any loopback origin in), but the hot-reload connection bypasses the proxy: behind
 * anything that exposes only the proxy (a dev server in a container or on another machine, a
 * tunnel, an https page that may not open a `ws:` socket on another port) hot reload stops, and the
 * dev server sees an `Origin` it did not serve.
 *
 * So the early script (./react19/early.ts) also wraps `WebSocket` in the page the proxy serves: a
 * socket to the dev server's own port, on a loopback name, the page's host name or the dev
 * server's, is opened on the page's own host instead, same path and query. Every other socket is
 * left as it is. The wrapper is a `Proxy` of the real constructor, so `instanceof`, the constants
 * (`WebSocket.OPEN`) and subclasses behave as before; a reconnect after the dev server restarts
 * makes a new socket and is rewritten the same way. Nothing in the app's config changes.
 */

/** The classic-script source that wraps `window.WebSocket` for a page served by the proxy in front of `target`. */
export function socketRewriteSource(target: URL): string {
  const port = target.port || "80";
  const host = target.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return `;(${rewriteSockets.toString()})(window, ${JSON.stringify(port)}, ${JSON.stringify(host)});\n`;
}

/**
 * Runs in the page (as source text: nothing outside its body may be used). `devPort` and `devHost` are
 * the dev server's port and host name as the proxy reaches it.
 */
export function rewriteSockets(win: object, devPort: string, devHost: string): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = win as any;
    const Native = w.WebSocket;
    if (typeof Native !== "function" || Native.__inspaSockets || typeof Proxy !== "function") return;
    const page = w.location;
    // A page on the dev server's own port is not behind the proxy: nothing to do.
    if (!page || String(page.port || (page.protocol === "https:" ? "443" : "80")) === devPort) return;
    const loopback = ["localhost", "127.0.0.1", "0.0.0.0", "::1", "::", devHost];
    const rewrite = (url: unknown): unknown => {
      try {
        const u = new URL(String(url), page.href);
        if (u.protocol !== "ws:" && u.protocol !== "wss:") return url;
        if ((u.port || (u.protocol === "wss:" ? "443" : "80")) !== devPort) return url;
        const name = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
        if (loopback.indexOf(name) < 0 && name !== String(page.hostname).replace(/^\[|\]$/g, "").toLowerCase()) return url;
        return `${page.protocol === "https:" ? "wss:" : "ws:"}//${page.host}${u.pathname}${u.search}`;
      } catch {
        return url;
      }
    };
    const Wrapped: object = new Proxy(Native, {
      construct(target: new (...a: unknown[]) => object, args: unknown[], newTarget: new (...a: unknown[]) => object): object {
        const next = args.length > 0 ? [rewrite(args[0]), ...args.slice(1)] : args;
        return Reflect.construct(target, next, newTarget === Wrapped ? target : newTarget);
      },
      get(target: Record<string | symbol, unknown>, key: string | symbol) {
        return key === "__inspaSockets" ? true : target[key];
      },
    });
    w.WebSocket = Wrapped;
  } catch {
    // the page keeps its own WebSocket: hot reload still goes where the app's client says
  }
}
