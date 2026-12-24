/**
 * What the proxy sees of the app, for frame status (FR-8, #442; master doc › E04 Frames › FR-8 Frame status). The
 * proxy only reports raw facts ({@link AppSignal}) to `ProxyOptions.onAppSignal`; ../frame-status.ts turns them into
 * the protocol's `frames.status.changed` and `project.build.changed` events. Nothing here changes what the browser or
 * the dev server get: a signal is heard after the bytes are on their way, and a listener that throws is ignored.
 *
 * - `redirect`: a page navigation (a `GET` the browser makes for a document or a frame) was answered with a 3xx and a
 *   `Location`. `from` is the path and query asked for, `to` where the browser goes next as a path and query of the
 *   proxy's own origin, or null when it leaves the proxy (an identity provider on another origin): then `provider` is
 *   that origin (http or https only) and `offsite` the path and query there ({@link offsiteRedirect}).
 * - `page`: a page navigation was answered 2xx with HTML.
 * - `reachable`: the dev server answered (any response, or a hot-reload socket it accepted).
 * - `unreachable`: the dev server refused the connection (`ECONNREFUSED`, `ECONNRESET` before it answered).
 * - `relay-lost`: a hot-reload socket was closed by the dev server while the page still had it open.
 * - `hmr`: one JSON text message the dev server sent on a hot-reload socket (Vite's `vite-hmr`, Next's
 *   `/_next/webpack-hmr`, webpack-dev-server's `/ws` once it greeted as one), or one JSON `data:` event of
 *   webpack-hot-middleware's Server-Sent Events (`/__webpack_hmr`, read as `via: "next"`: the same `building`, `built`
 *   and `sync` actions, which Next's took from it; {@link createSseTap}). Read off the dev server's side of the
 *   pipe; the bytes reach the page unchanged. `socket` numbers the hot-reload socket it came on (one per upgrade, from
 *   1), so a reader can tell a rebuild (`building` then `built` on one socket) from what a socket hears on connect;
 *   `relay-lost` carries the same number.
 */
import type { IncomingMessage } from "node:http";

/** Which dev server's hot-reload socket a WebSocket upgrade is. */
export type HmrKind = "vite" | "next" | "webpack";

export type AppSignal =
  | { kind: "redirect"; from: string; to: string | null; status: number; provider?: string; offsite?: string }
  | { kind: "page"; route: string; status: number }
  | { kind: "reachable" }
  | { kind: "unreachable"; code: string }
  | { kind: "relay-lost"; via: HmrKind; socket?: number }
  | { kind: "hmr"; via: HmrKind; message: unknown; socket?: number };

export type AppSignalListener = (signal: AppSignal) => void;

/** The biggest hot-reload message read (a longer one passes through unread). */
export const MAX_HMR_MESSAGE = 1024 * 1024;
/** The longest 101 answer head read before the tap gives up. */
const MAX_HEAD = 16 * 1024;

/**
 * Which hot-reload socket `req` opens, or null for any other WebSocket (the app's own). Vite's client asks for the
 * `vite-hmr` subprotocol; Next's is `/_next/webpack-hmr` (`/_next/hmr` from 16.4); webpack-dev-server's is `/ws` (or SockJS's `/sockjs-node`).
 */
export function hmrKind(req: Pick<IncomingMessage, "url" | "headers">): HmrKind | null {
  const protocols = String(req.headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((p) => p.trim());
  if (protocols.includes("vite-hmr")) return "vite";
  const path = (req.url ?? "/").split(/[?#]/)[0] ?? "/";
  if (path.startsWith("/_next/webpack-hmr") || path.startsWith("/_next/hmr")) return "next";
  if (path === "/ws" || path.startsWith("/sockjs-node")) return "webpack";
  return null;
}

/**
 * Whether a message on a `/ws` socket is webpack-dev-server's own (it greets with `hot`, `liveReload`, `hash`, …):
 * until one is, the socket may be the app's, and is neither read for the build nor counted when it closes.
 */
export function isWebpackDevServerHello(message: unknown): boolean {
  const type = message && typeof message === "object" ? (message as { type?: unknown }).type : undefined;
  return type === "hot" || type === "liveReload" || type === "hash" || type === "reconnect" || type === "overlay";
}

/**
 * Where a redirect sends the browser, as a path and query of the proxy (`/login?next=%2Fsettings`), or null when it
 * leaves the proxy's origin. `location` is the `Location` the browser gets (after ./session.ts's rewrite), `from` the
 * request's path and `browserHost` the `host:port` the browser reached the proxy under.
 */
export function redirectRoute(location: string, from: string, browserHost: string): string | null {
  try {
    const origin = `http://${browserHost}`;
    const url = new URL(location, new URL(from, origin));
    return url.origin === origin ? `${url.pathname}${url.search}` : null;
  } catch {
    return null;
  }
}

/**
 * Where a redirect that leaves the proxy's origin sends the browser: the other origin (an identity provider,
 * `https://accounts.example.com`) and the path and query there (`/oauth/authorize?client_id=…`). Null when it stays on
 * the proxy, is not http or https, or can't be read.
 */
export function offsiteRedirect(location: string, from: string, browserHost: string): { provider: string; path: string } | null {
  try {
    const origin = `http://${browserHost}`;
    const url = new URL(location, new URL(from, origin));
    if (url.origin === origin || (url.protocol !== "https:" && url.protocol !== "http:")) return null;
    return { provider: url.origin, path: `${url.pathname}${url.search}` };
  } catch {
    return null;
  }
}

/** Calls `listener` with `signal`, never throwing: a signal must not break the response it came from. */
export function safeSignal(listener: AppSignalListener | undefined, signal: AppSignal): void {
  if (!listener) return;
  try {
    listener(signal);
  } catch {
    /* frame status is best effort */
  }
}

/**
 * A reader of the dev server's side of an upgraded socket (feed it every chunk the dev server sends, from its first
 * byte): it skips the `101` answer, then calls `onText` with every whole text message (fragments joined). It gives up
 * (and reads nothing more) on an answer that is not `101`, a head over 16 KB, or a close frame. Binary messages,
 * compressed ones (`RSV1`, permessage-deflate) and messages over `max` bytes are skipped without being kept.
 * `onOpen` hears the answer's status once, `onClose` a close frame. With `noHead` it reads frames from the first byte:
 * the page's side (masked frames), where only its close frame matters.
 */
export function createWsTextTap(
  onText: (text: string) => void,
  opts: { max?: number; onOpen?: (status: number) => void; onClose?: () => void; noHead?: boolean } = {},
): (chunk: Buffer) => void {
  const max = opts.max ?? MAX_HMR_MESSAGE;
  let done = false;
  let headRead = opts.noHead === true;
  let buf: Buffer = Buffer.alloc(0);
  /** Bytes of a skipped frame still to come. */
  let skip = 0;
  /** The text message being joined from its fragments. */
  let parts: Buffer[] = [];
  let partsLength = 0;
  /** The current message is skipped (binary, compressed or too big) until the next one starts. */
  let dropping = false;

  const readHead = (): boolean => {
    const end = buf.indexOf("\r\n\r\n");
    if (end < 0) {
      if (buf.length > MAX_HEAD) done = true;
      return false;
    }
    const statusLine = buf.subarray(0, Math.min(end, 64)).toString("latin1");
    const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(statusLine)?.[1] ?? 0);
    opts.onOpen?.(status);
    if (status !== 101) {
      done = true;
      return false;
    }
    headRead = true;
    buf = buf.subarray(end + 4);
    return true;
  };

  return (chunk) => {
    if (done) return;
    if (skip > 0) {
      const n = Math.min(skip, chunk.length);
      skip -= n;
      chunk = chunk.subarray(n);
      if (!chunk.length) return;
    }
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    if (!headRead && !readHead()) return;
    for (;;) {
      if (buf.length < 2) return;
      const b0 = buf[0]!;
      const b1 = buf[1]!;
      const fin = (b0 & 0x80) !== 0;
      const compressed = (b0 & 0x40) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let length = b1 & 0x7f;
      let at = 2;
      if (length === 126) {
        if (buf.length < 4) return;
        length = buf.readUInt16BE(2);
        at = 4;
      } else if (length === 127) {
        if (buf.length < 10) return;
        length = buf.readUInt32BE(2) * 2 ** 32 + buf.readUInt32BE(6);
        at = 10;
      }
      const maskAt = at;
      if (masked) at += 4;
      if (buf.length < at) return;
      if (opcode >= 8) {
        // Control frames: a close ends the reading; ping and pong carry nothing for us.
        if (opcode === 8) {
          done = true;
          opts.onClose?.();
          return;
        }
        if (buf.length < at + length) return;
        buf = buf.subarray(at + length);
        continue;
      }
      if (opcode !== 0) {
        // A new message: text is read unless compressed; anything else is skipped.
        parts = [];
        partsLength = 0;
        dropping = opcode !== 1 || compressed;
      }
      if (!dropping && partsLength + length > max) {
        dropping = true;
        parts = [];
        partsLength = 0;
      }
      if (dropping) {
        const available = buf.length - at;
        if (available >= length) buf = buf.subarray(at + length);
        else {
          skip = length - available;
          buf = Buffer.alloc(0);
        }
        continue;
      }
      if (buf.length < at + length) return;
      const payload = Buffer.from(buf.subarray(at, at + length));
      if (masked) for (let i = 0; i < payload.length; i++) payload[i]! ^= buf[maskAt + (i % 4)]!;
      buf = buf.subarray(at + length);
      parts.push(payload);
      partsLength += length;
      if (fin) {
        const text = Buffer.concat(parts).toString("utf8");
        parts = [];
        partsLength = 0;
        try {
          onText(text);
        } catch {
          /* a reader must not break the relay */
        }
      }
    }
  };
}

/** Whether a request is webpack-hot-middleware's event stream (`/__webpack_hmr`, its default path). */
export function isWebpackHotMiddleware(url: string | undefined): boolean {
  return ((url ?? "/").split(/[?#]/)[0] ?? "/").startsWith("/__webpack_hmr");
}

/**
 * A reader of a `text/event-stream` body (feed it every chunk as it comes): calls `onData` with each event's `data`
 * (its `data:` lines joined with `\n`). Comments, other fields and webpack-hot-middleware's heartbeat (`data: 💓`, not
 * JSON) reach `onData` or not as they are; the caller parses. Gives up on a line over `max` bytes.
 */
export function createSseTap(onData: (data: string) => void, max = MAX_HMR_MESSAGE): (chunk: Buffer) => void {
  let rest = "";
  let data: string[] = [];
  let done = false;
  const decoder = new TextDecoder();
  return (chunk) => {
    if (done) return;
    rest += decoder.decode(chunk, { stream: true });
    for (;;) {
      const nl = rest.search(/\r\n|\r|\n/);
      if (nl < 0) break;
      const lineText = rest.slice(0, nl);
      rest = rest.slice(rest[nl] === "\r" && rest[nl + 1] === "\n" ? nl + 2 : nl + 1);
      if (lineText === "") {
        if (data.length) {
          const text = data.join("\n");
          data = [];
          try {
            onData(text);
          } catch {
            /* a reader must not break the relay */
          }
        }
        continue;
      }
      if (lineText.startsWith("data:")) data.push(lineText.slice(lineText[5] === " " ? 6 : 5));
    }
    if (rest.length > max) done = true;
  };
}
