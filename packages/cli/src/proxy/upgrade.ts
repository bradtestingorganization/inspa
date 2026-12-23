/**
 * Hot-reload connections through the local proxy (#1425). See ./index.ts for the proxy itself.
 *
 * Dev servers push updates to the page over a connection on the page's own host: a WebSocket
 * (Vite's `vite-hmr`, webpack-dev-server, Next's `/_next/webpack-hmr`, Turbopack) or an event
 * stream (webpack-hot-middleware's `/__webpack_hmr`). Behind the proxy the page's host is the
 * proxy, so both must pass through it or every edit needs a manual refresh.
 *
 * ## WebSocket upgrades: `forwardUpgrades(server, targetUrl)`
 * - Each `Upgrade` request opens one TCP connection to the dev server. The request line and the
 *   headers are sent as the browser sent them (same order and casing, `Sec-WebSocket-Key`,
 *   `Sec-WebSocket-Protocol`, `Sec-WebSocket-Extensions`, cookies, ...), and from then on the two
 *   sockets are piped both ways byte for byte: the dev server's `101` answer and every frame.
 *   The proxy never parses, unmasks or re-frames anything, so compression and subprotocols are
 *   whatever the two ends agree on.
 * - `Host` and `Origin` are rewritten to the target, so the dev server sees the connection it would
 *   get without the proxy (Vite's host check, Next's dev-origin check). This is done only for a
 *   page of the proxy itself: `Host` is a loopback name (`127.0.0.1`, `localhost`, `[::1]`) and
 *   `Origin`, if sent, is that same host. A WebSocket opened by any other site keeps its real
 *   `Host` and `Origin`, so the dev server's own cross-site check still sees and refuses it.
 * - Upgrades under `/__inspa/` are the proxy's own namespace and are refused (`404`).
 * - An upgrade request the proxy would not forward as a plain request either (no `Host`, two `Host`
 *   headers, a target that is not a path: ./request-check.ts, #1722) is refused with `400`. An exception
 *   while handling one upgrade closes that socket (`502` if nothing was sent) and is reported to
 *   `onError` without the request's contents; it never ends the process.
 * - The dev server cannot be reached: `502` and the socket is closed, which the app's client
 *   reads as "server down" and retries. The dev server goes away later: the browser's socket is
 *   closed too (and the other way round), so the app's own client reconnects through the proxy
 *   when the server is back.
 * - An `https:` target (a deployed preview, #851) is reached over TLS (`wss:` to it), checked against Node's
 *   own CAs plus `ca`, with the target's name as SNI; the page still talks plain `ws:` to the proxy.
 * - `close()` on the returned handle drops every proxied socket: `server.closeAllConnections()`
 *   no longer knows them once they are upgraded.
 * - Frame status (FR-8, #442, ./app-signals.ts): with `onSignal`, the dev server refusing the connection is
 *   `unreachable`, and on a hot-reload socket (Vite's `vite-hmr`, Next's `/_next/webpack-hmr`, webpack-dev-server's
 *   `/ws`) its `101` is `reachable`, each JSON text message it sends is `hmr`, and its side closing while the page's
 *   is open (and the page sent no close frame) is `relay-lost`. The messages are read off what is piped; nothing sent
 *   changes.
 *
 * ## Event streams: `isEventStream(contentType)`
 * A `text/event-stream` response needs no special route: the proxy already relays a body chunk by
 * chunk and injects only into `text/html`. ./index.ts uses `isEventStream` to send the response
 * headers at once (an `EventSource` is "open" when the headers arrive, which may be long before
 * the first event) and to turn off Nagle's algorithm so small events are not held back.
 */
import type { IncomingMessage, Server } from "node:http";
import { readdirSync, statSync } from "node:fs";
import net, { type Socket } from "node:net";
import { join } from "node:path";
import tls from "node:tls";
import { Transform, type Duplex } from "node:stream";
import { connectionRefused, failureLine, requestProblem } from "./request-check.js";
import { type AppSignalListener, createWsTextTap, hmrKind, isWebpackDevServerHello, safeSignal } from "./app-signals.js";

/** Everything under this path belongs to the proxy (same value as `RESERVED_PREFIX` in ./index.ts). */
const RESERVED = "/__inspa/";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

export interface UpgradeHandle {
  /** Number of proxied connections that are open right now. */
  readonly open: number;
  /** Stop forwarding and drop every proxied connection (browser side and dev-server side). */
  close(): void;
}

/** Whether a `Content-Type` value is an event stream (Server-Sent Events). */
export function isEventStream(contentType: string | undefined): boolean {
  return /^text\/event-stream\s*(;|$)/i.test((contentType ?? "").trim());
}

/**
 * How long one address of `localhost` gets before the next is tried. Node's own 250 ms runs out while a busy process is
 * late to see a connection that is already open; the page's client then never reconnects, and it stops updating. An
 * address nothing listens on refuses at once, so waiting longer costs nothing.
 */
export const DEV_SERVER_CONNECT = { autoSelectFamilyAttemptTimeout: 10_000 };

/** `host[:port]` → the lowercased host without the port (`[::1]:3000` → `[::1]`). */
function hostName(host: string): string {
  return host.trim().toLowerCase().replace(/:\d+$/, "");
}

/**
 * The request head to send to the dev server: the browser's own, with `Host` and `Origin` pointed
 * at `target` when the request comes from a page of the proxy (see the file header).
 */
export function upgradeHead(req: Pick<IncomingMessage, "method" | "url" | "rawHeaders" | "headers">, target: URL): string {
  const host = req.headers.host ?? "";
  const origin = req.headers.origin;
  const own = LOOPBACK.has(hostName(host)) && (origin === undefined || origin.toLowerCase() === `http://${host.trim().toLowerCase()}`);
  const lines = [`${req.method ?? "GET"} ${req.url ?? "/"} HTTP/1.1`];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i]!;
    const lower = name.toLowerCase();
    let value = req.rawHeaders[i + 1]!;
    if (own && lower === "host") value = target.host;
    else if (own && lower === "origin") value = target.origin;
    lines.push(`${name}: ${value}`);
  }
  return `${lines.join("\r\n")}\r\n\r\n`;
}

function refuse(socket: Duplex, status: number, reason: string, body: string): void {
  if (socket.writable) {
    socket.end(
      `HTTP/1.1 ${status} ${reason}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
    );
  }
  // `end` flushes the answer first; if the browser never reads it, do not keep the socket.
  setTimeout(() => socket.destroy(), 1000).unref();
}

/** How long after a design's folder is made the dev server can still ask for a reload because of it. */
const DESIGN_NEW_MS = 60_000;

function designJustMade(root: string): boolean {
  const dir = join(root, ".inspa", "worktrees", "designs");
  try {
    return readdirSync(dir).some((d) => Date.now() - statSync(join(dir, d)).birthtimeMs < DESIGN_NEW_MS);
  } catch {
    return false;
  }
}

/**
 * A design's folder is inside the project, so Vite without Inspa's plugin sees its files appear and reloads the app
 * they were copied from, which loses the first change while it is on that page. Such a reload gets a type Vite's client
 * ignores, of the same length, so the socket's frames stay whole.
 */
export function quietDesignReloads(chunk: Buffer, root: string): Buffer {
  const said = '"type":"full-reload"';
  if (!chunk.includes(said)) return chunk;
  const text = chunk.toString("latin1");
  const next = text.replace(/"type":"full-reload"(?=,"path":"(\/\.inspa\/|\*"))/g, (all, path: string) =>
    path !== '*"' || designJustMade(root) ? '"type":"inspa-quiet"' : all,
  );
  return next === text ? chunk : Buffer.from(next, "latin1");
}

/**
 * Forward every `Upgrade` request `server` gets to the dev server at `target` and pipe the two
 * sockets together. Call `close()` on the result when the proxy stops.
 */
export function forwardUpgrades(
  server: Server,
  target: URL,
  onError: (line: string) => void = (line) => console.error(line),
  onSignal?: AppSignalListener,
  ca?: string | Buffer,
  root?: string,
): UpgradeHandle {
  const secure = target.protocol === "https:";
  const sockets = new Set<Duplex>();
  let closing = false;
  /** Hot-reload sockets opened so far: each gets the next number, for its signals (FR-8). */
  let hmrSockets = 0;
  const track = (socket: Duplex): void => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };

  /** The last resort for one upgrade: logged without its contents, answered `502` (or just closed once piping). */
  const failed = (err: unknown, client: Duplex, upstream?: Socket): void => {
    try {
      onError(failureLine(err, 502));
    } catch {
      // A broken logger must not end the process either.
    }
    upstream?.destroy();
    refuse(client, 502, "Bad Gateway", "Inspa proxy: the request could not be passed to the dev server.\n");
  };

  const onUpgrade = (req: IncomingMessage, client: Duplex, head: Buffer): void => {
    try {
      forward(req, client, head);
    } catch (err) {
      failed(err, client);
    }
  };

  const forward = (req: IncomingMessage, client: Duplex, head: Buffer): void => {
    track(client);
    // A dropped browser tab must not crash the proxy.
    client.on("error", () => client.destroy());

    // An upgrade pipelined behind a request the proxy refused (#1743): never forwarded. The `400` in
    // front of it is still queued on this socket and closes it once it is out.
    if (connectionRefused(client)) return;
    const problem = requestProblem(req);
    if (problem !== null) {
      refuse(client, 400, "Bad Request", `Inspa proxy: bad request (${problem}).\n`);
      return;
    }
    if ((req.url ?? "/").startsWith(RESERVED)) {
      refuse(client, 404, "Not Found", "Inspa proxy: not found.\n");
      return;
    }

    const host = target.hostname.replace(/^\[|\]$/g, "");
    const upstream: Socket = secure
      ? tls.connect({
          host,
          port: Number(target.port) || 443,
          ...(net.isIP(host) ? {} : { servername: host }),
          ...(ca ? { ca: [...tls.rootCertificates, ca] } : {}),
        })
      : net.connect({ host, port: Number(target.port) || 80, ...DEV_SERVER_CONNECT });
    track(upstream);
    let connected = false;
    // Frame status (FR-8): the dev server accepted the socket, and whether the page went first (left, or asked to close).
    let opened = false;
    let clientGone = false;
    let pageClosed = false;
    const hmr = onSignal ? hmrKind(req) : null;
    const socketId = hmr ? ++hmrSockets : 0;
    let confirmed = hmr !== "webpack";

    upstream.on("error", (err: NodeJS.ErrnoException) => {
      if (!connected && (err.code === "ECONNREFUSED" || err.code === "ECONNRESET")) safeSignal(onSignal, { kind: "unreachable", code: err.code });
      if (!connected) {
        refuse(
          client,
          502,
          "Bad Gateway",
          `Inspa proxy: could not reach the dev server at ${target.origin} (${err.code ?? err.message}). Is it still running?\n`,
        );
      } else {
        client.destroy();
      }
      upstream.destroy();
    });
    // Either side gone: the other must go too, so the app's client notices and reconnects.
    upstream.on("close", () => {
      // The dev server let go of a hot-reload socket the page still had open (FR-8): the frame gets no more updates.
      if (hmr && opened && confirmed && !clientGone && !pageClosed && !closing) safeSignal(onSignal, { kind: "relay-lost", via: hmr, socket: socketId });
      if (connected) client.destroy();
    });
    client.on("close", () => {
      clientGone = true;
      upstream.destroy();
    });

    upstream.on(secure ? "secureConnect" : "connect", () => {
      try {
        connect();
      } catch (err) {
        // Nothing of the dev server's answer has reached the browser yet: the head is written first.
        failed(err, client, upstream);
      }
    });
    const connect = (): void => {
      connected = true;
      // Hot-reload messages are small and time matters: no Nagle delay, and no idle timeout (a
      // connection with nothing to say for minutes is the normal case).
      upstream.setNoDelay(true);
      upstream.setTimeout(0);
      if (client instanceof net.Socket) {
        client.setNoDelay(true);
        client.setTimeout(0);
      }
      if (hmr) {
        const via = hmr;
        const tap = createWsTextTap(
          (text) => {
            let message: unknown;
            try {
              message = JSON.parse(text);
            } catch {
              return;
            }
            // `/ws` is also a common path for an app's own socket: it counts once it spoke webpack-dev-server.
            if (!confirmed) {
              if (!isWebpackDevServerHello(message)) return;
              confirmed = true;
            }
            safeSignal(onSignal, { kind: "hmr", via, message, socket: socketId });
          },
          {
            onOpen: (status) => {
              if (status !== 101) return;
              opened = true;
              safeSignal(onSignal, { kind: "reachable" });
            },
          },
        );
        upstream.on("data", tap);
        // The page's side: only whether it asked to close (then the dev server closing after is no loss).
        const pageTap = createWsTextTap(() => undefined, { noHead: true, max: 0, onClose: () => (pageClosed = true) });
        if (head.length) pageTap(head);
        client.on("data", pageTap);
      }
      upstream.write(upgradeHead(req, target));
      // Bytes the browser sent right behind the request head.
      if (head.length) upstream.write(head);
      client.pipe(upstream);
      if (root && hmrKind(req) === "vite") {
        const quiet = new Transform({ transform: (chunk: Buffer, _e, done) => done(null, quietDesignReloads(chunk, root)) });
        upstream.pipe(quiet).pipe(client);
      } else upstream.pipe(client);
    };
  };

  server.on("upgrade", onUpgrade);

  return {
    get open() {
      // Two sockets per proxied connection (browser side, dev-server side).
      return Math.ceil(sockets.size / 2);
    },
    close() {
      closing = true;
      server.off("upgrade", onUpgrade);
      for (const socket of sockets) socket.destroy();
      sockets.clear();
    },
  };
}
