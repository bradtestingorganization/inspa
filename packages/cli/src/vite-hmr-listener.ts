/**
 * Build broken on the plugin path (FR-8, SF-6; #1763). An app with `@inspa/vite-plugin` in its config is opened
 * directly, not through the proxy (./app-proxy.ts), so the proxy's tap (./proxy/app-signals.ts) never hears what the
 * dev server says on its hot-reload socket. Here the daemon opens a hot-reload socket of its own on the dev server
 * (Vite's `vite-hmr` subprotocol, at the app's base path) and hands each JSON message over as the same `hmr` signal
 * the tap would, so ./build-status.ts reads it unchanged.
 *
 * Vite sends `{ type: "error" }` to every hot-reload client when a module fails to transform (its error middleware
 * broadcasts it), and again to each new client that connects while the error stands; `update` and `full-reload`
 * follow once it is fixed. So this socket hears what the frames hear, whether or not a frame is open.
 *
 * Vite accepts a hot-reload socket without its token when the upgrade carries no `Origin` (a non-browser client),
 * which is what `ws` sends by default. A custom `server.hmr.port` or `server.hmr.path` is not followed: the socket is
 * opened on the dev server's own port and base path.
 *
 * The socket is opened again after it closes (Restart app, a dev server that is still starting), every `retryMs`,
 * until {@link ViteHmrListener.close}.
 */
import WebSocket from "ws";
import type { AppSignal } from "./proxy/app-signals.js";

export interface ViteHmrListenerOptions {
  /** The dev server's URL (`http://localhost:5173/` or with its base path). */
  devUrl: string;
  /** Called with one `{ kind: "hmr", via: "vite" }` signal per JSON message. A listener that throws is ignored. */
  onSignal: (signal: AppSignal) => void;
  /** How long to wait before opening the socket again after it closed. Default 1000 ms. */
  retryMs?: number;
}

export interface ViteHmrListener {
  close(): void;
}

/** The dev server's hot-reload socket URL for `devUrl`: same host and port, `ws:`/`wss:`, the base path. */
export function viteHmrSocketUrl(devUrl: string): string {
  const u = new URL(devUrl);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.search = "";
  u.hash = "";
  if (!u.pathname.endsWith("/")) u.pathname = `${u.pathname}/`;
  return u.toString();
}

export function listenToViteHmr(opts: ViteHmrListenerOptions): ViteHmrListener {
  const url = viteHmrSocketUrl(opts.devUrl);
  const retryMs = opts.retryMs ?? 1000;
  let closed = false;
  let socket: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const emit = (signal: AppSignal) => {
    try {
      opts.onSignal(signal);
    } catch {
      // A listener's failure is not the socket's.
    }
  };

  const open = () => {
    timer = undefined;
    if (closed) return;
    const ws = new WebSocket(url, "vite-hmr", { rejectUnauthorized: false });
    socket = ws;
    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      let message: unknown;
      try {
        message = JSON.parse(data.toString());
      } catch {
        return;
      }
      emit({ kind: "hmr", via: "vite", message });
    });
    ws.on("error", () => {
      // `close` follows; it schedules the next attempt.
    });
    ws.on("close", () => {
      if (socket === ws) socket = undefined;
      if (!closed && !timer) {
        timer = setTimeout(open, retryMs);
        timer.unref?.();
      }
    });
  };

  open();
  return {
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      socket?.terminate();
      socket = undefined;
    },
  };
}
