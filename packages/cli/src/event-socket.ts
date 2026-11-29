/**
 * The event socket (#12, docs/architecture.md › Processes and wires: "editor ⇄ daemon = commands (RPC) + events on
 * one WebSocket"): `GET /api/events` upgraded to a WebSocket that carries the daemon's {@link EventBus} to the editor.
 * Frames and their meaning are `@inspa/protocol`'s (`events.ts`): `hello`, then the missed events when the client
 * resumes (`?boot=…&after=<seq>`), then every event as it is published. The daemon only sends; what a client sends is
 * ignored.
 *
 * - The upgrade is checked by server.ts's `upgrade` handler (guard.ts `checkRequest`: loopback Host, same-origin
 *   Origin or the session token) before it reaches {@link EventSocket.handleUpgrade}.
 * - `hello`, the replay and the subscription happen in one synchronous block, so no event is lost or sent twice
 *   between the replay and the live ones.
 * - A client more than `maxBufferedBytes` behind is closed with `EVENT_SOCKET_TOO_SLOW`; it resumes with `after`.
 * - Dead clients are found by ping every `pingMs` and dropped.
 * - The existing SSE and polling routes (`/api/presence`, `/api/session`, …) are unchanged; moving the editor onto
 *   this socket is the editor lane's.
 */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { EVENT_SOCKET_TOO_SLOW, EVENT_SOCKET_VERSION, EventSocketQuerySchema, type EventHelloFrame } from "@inspa/protocol";
import { WebSocket, WebSocketServer } from "ws";
import type { EventBus } from "./event-bus.js";

/** The socket's path (also `EVENT_SOCKET_PATH` in `@inspa/protocol`; written out so the route walk in commands.test.ts finds it). */
export const EVENTS_PATH = "/api/events";

export interface EventSocketOptions {
  /** Close a client that has this many bytes not yet sent (default 4 MiB). */
  maxBufferedBytes?: number;
  /** Ping interval for finding dead clients (default 30 s; 0 turns it off). */
  pingMs?: number;
}

export interface EventSocket {
  /** Take over an upgrade the guard has passed: answer it on `socket`. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
  /** How many clients are connected. */
  clients(): number;
  /** Drop every client and stop. */
  close(): Promise<void>;
}

function refuse(socket: Duplex, status: number, text: string, body: string): void {
  socket.end(
    `HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}

export function createEventSocket(bus: EventBus, opts: EventSocketOptions = {}): EventSocket {
  const maxBuffered = opts.maxBufferedBytes ?? 4 * 1024 * 1024;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const alive = new WeakMap<WebSocket, boolean>();
  const pingMs = opts.pingMs ?? 30_000;
  const pinger =
    pingMs > 0
      ? setInterval(() => {
          for (const ws of wss.clients) {
            if (alive.get(ws) === false) {
              ws.terminate();
              continue;
            }
            alive.set(ws, false);
            ws.ping();
          }
        }, pingMs)
      : undefined;
  pinger?.unref();

  const connect = (ws: WebSocket, resume: { boot: string; after: number } | undefined) => {
    alive.set(ws, true);
    ws.on("pong", () => alive.set(ws, true));
    ws.on("error", () => ws.terminate());
    const send = (data: string) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > maxBuffered) {
        ws.close(EVENT_SOCKET_TOO_SLOW, "too far behind: reconnect with after");
        return;
      }
      ws.send(data);
    };
    // One synchronous block: hello, the replay, then the live events.
    const { replay, frames } = bus.replay(resume);
    const hello: EventHelloFrame = { kind: "hello", v: EVENT_SOCKET_VERSION, boot: bus.boot, latest: bus.latest(), replay, replayed: frames.length };
    send(JSON.stringify(hello));
    for (const frame of frames) send(JSON.stringify(frame));
    const unsubscribe = bus.subscribe((frame) => send(JSON.stringify(frame)));
    ws.on("close", unsubscribe);
  };

  return {
    handleUpgrade(req, socket, head) {
      const params = new URL(req.url ?? "/", "http://x").searchParams;
      const raw: Record<string, string> = {};
      for (const name of ["boot", "after"]) {
        const v = params.get(name);
        if (v !== null && v !== "") raw[name] = v;
      }
      const query = EventSocketQuerySchema.safeParse(raw);
      if (!query.success) {
        const error = `events.socket: invalid query: ${query.error.issues.map((i) => i.message).join("; ")}`;
        return refuse(socket, 400, "Bad Request", JSON.stringify({ ok: false, error, reason: "invalid-request" }));
      }
      const { boot, after } = query.data;
      const resume = boot !== undefined && after !== undefined ? { boot, after: Number(after) } : undefined;
      wss.handleUpgrade(req, socket, head, (ws) => connect(ws, resume));
    },
    clients: () => wss.clients.size,
    close() {
      if (pinger) clearInterval(pinger);
      for (const ws of wss.clients) ws.terminate();
      return new Promise<void>((ok) => wss.close(() => ok()));
    },
  };
}
