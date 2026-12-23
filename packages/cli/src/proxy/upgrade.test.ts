import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import dns from "node:dns";
import http, { type IncomingHttpHeaders, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SCRIPT_TAG, startProxy, type ProxyHandle } from "./index.js";
import { isEventStream, quietDesignReloads, upgradeHead } from "./upgrade.js";

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** One unmasked text frame (server → client). */
function textFrame(text: string): Buffer {
  const payload = Buffer.from(text);
  const head = payload.length < 126 ? Buffer.from([0x81, payload.length]) : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff]);
  return Buffer.concat([head, payload]);
}

/** Calls `onText` for every complete masked text frame a client sends, `onClose` for a close frame (payloads < 64 KB). */
function readFrames(socket: Duplex, onText: (text: string) => void, onClose: () => void): void {
  let buf = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const opcode = buf[0]! & 0x0f;
      let len = buf[1]! & 0x7f;
      let at = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        at = 4;
      }
      if (buf.length < at + 4 + len) return;
      const mask = buf.subarray(at, at + 4);
      const payload = Buffer.from(buf.subarray(at + 4, at + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i % 4]!;
      buf = buf.subarray(at + 4 + len);
      if (opcode === 1) onText(payload.toString());
      else if (opcode === 8) onClose();
    }
  });
}

interface SeenUpgrade {
  url: string;
  headers: IncomingHttpHeaders;
  rawHeaders: string[];
}

/**
 * A stand-in dev server with the two kinds of hot-reload connection:
 * - WebSocket: `/raw` answers 101 and echoes bytes as they are; `/reject` answers 403; any other
 *   path is a real (minimal) WebSocket endpoint that greets with `{"type":"connected"}` and answers
 *   every text message with `echo:<message>`.
 * - `GET /events`: an event stream. Headers go out at once; events go out when the test calls `emit`.
 */
class DevServer {
  server!: Server;
  port = 0;
  upgrades: SeenUpgrade[] = [];
  sockets = new Set<Duplex>();
  streams = new Set<http.ServerResponse>();
  streamClosed = 0;
  requests: string[] = [];

  get origin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  /** Listen on a free port the first time, on the same port again after `stop()`. */
  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      this.requests.push(req.url ?? "");
      if (req.url === "/events") {
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
        res.flushHeaders();
        this.streams.add(res);
        res.on("close", () => {
          this.streams.delete(res);
          this.streamClosed++;
        });
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<!doctype html><html><head></head><body>ok</body></html>");
    });
    this.server.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
    });
    this.server.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
      const url = req.url ?? "/";
      this.upgrades.push({ url, headers: req.headers, rawHeaders: req.rawHeaders });
      socket.on("error", () => socket.destroy());
      // An http server's sockets stay half-open after the peer's FIN: close like a WebSocket server does.
      socket.on("end", () => socket.end());
      if (url === "/reject") {
        socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 3\r\nConnection: close\r\nX-Why: origin\r\n\r\nno\n");
        return;
      }
      const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}${WS_GUID}`).digest("base64");
      const protocol = (req.headers["sec-websocket-protocol"] ?? "").split(",")[0]!.trim();
      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          ...(protocol ? [`Sec-WebSocket-Protocol: ${protocol}`] : []),
          "X-Dev-Server: fixture",
          "",
          "",
        ].join("\r\n"),
      );
      if (url === "/raw") {
        socket.on("data", (chunk: Buffer) => socket.write(chunk));
        return;
      }
      socket.write(textFrame(JSON.stringify({ type: "connected" })));
      readFrames(
        socket,
        (text) => socket.write(textFrame(`echo:${text}`)),
        () => socket.end(Buffer.from([0x88, 0x00])),
      );
    });
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.port, "127.0.0.1", () => resolve());
    });
    this.port = (this.server.address() as AddressInfo).port;
  }

  /** Send one event to every open stream. */
  emit(data: string): void {
    for (const res of this.streams) res.write(`data: ${data}\n\n`);
  }

  /** Stop like a killed dev server: the port is freed and every connection is dropped. */
  async stop(): Promise<void> {
    const closed = new Promise<void>((resolve) => this.server.close(() => resolve()));
    for (const socket of this.sockets) socket.destroy();
    await closed;
  }
}

interface RawUpgrade {
  status: number;
  headers: IncomingHttpHeaders;
  /** The upgraded socket (status 101), else undefined. */
  socket?: Duplex;
  body: string;
}

/** A hand-made upgrade request, so the test controls every header and sees the raw bytes after the 101. */
function upgrade(base: string, pathname: string, headers: Record<string, string> = {}): Promise<RawUpgrade> {
  return new Promise((resolve, reject) => {
    const req = http.request(base + pathname, {
      agent: false,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
        ...headers,
      },
    });
    req.on("upgrade", (res, socket) => resolve({ status: res.statusCode ?? 0, headers: res.headers, socket, body: "" }));
    req.on("response", (res) => {
      let body = "";
      res.on("data", (c: Buffer) => (body += c.toString()));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

/** Resolves with the bytes read from `socket` once `bytes` of them arrived. */
function readBytes(socket: Duplex, bytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let got = 0;
    const onData = (c: Buffer): void => {
      chunks.push(c);
      got += c.length;
      if (got >= bytes) {
        socket.off("data", onData);
        resolve(Buffer.concat(chunks));
      }
    };
    socket.on("data", onData);
    socket.once("error", reject);
    socket.once("close", () => reject(new Error(`socket closed after ${got} of ${bytes} bytes`)));
  });
}

const closed = (socket: Duplex): Promise<void> => new Promise((resolve) => (socket.destroyed ? resolve() : socket.once("close", () => resolve())));

async function until(check: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** A browser-style WebSocket client (Node's built-in one) that collects its text messages. */
function connect(url: string, protocol?: string): { ws: WebSocket; messages: string[]; opened: Promise<void>; closed: Promise<void> } {
  const ws = protocol ? new WebSocket(url, protocol) : new WebSocket(url);
  const messages: string[] = [];
  ws.addEventListener("message", (e) => messages.push(String(e.data)));
  const done = new Promise<void>((resolve) => ws.addEventListener("close", () => resolve()));
  const opened = new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", () => reject(new Error(`WebSocket to ${url} failed`)));
    ws.addEventListener("close", () => reject(new Error(`WebSocket to ${url} closed before it opened`)));
  });
  return { ws, messages, opened, closed: done };
}

const dev = new DevServer();
let proxy: ProxyHandle;
let wsUrl: string;
const toClose: Duplex[] = [];

beforeAll(async () => {
  await dev.start();
  proxy = await startProxy({ target: dev.origin, root: "/app" });
  wsUrl = proxy.url.replace("http:", "ws:");
});

afterEach(() => {
  for (const socket of toClose.splice(0)) socket.destroy();
});

afterAll(async () => {
  await proxy.close();
  await dev.stop();
});

describe("WebSocket upgrades through the proxy", () => {
  it("a real WebSocket client connects with its subprotocol and talks both ways", async () => {
    const before = dev.upgrades.length;
    const { ws, messages, opened, closed: wsClosed } = connect(`${wsUrl}/?token=abc123`, "vite-hmr");
    await opened;
    // The dev server's answer (Sec-WebSocket-Accept, Sec-WebSocket-Protocol) reached the client as sent,
    // or the client would have failed the handshake.
    expect(ws.protocol).toBe("vite-hmr");
    await until(() => messages.length === 1, "the dev server's greeting");
    expect(JSON.parse(messages[0]!)).toEqual({ type: "connected" });
    ws.send("ping ✓");
    ws.send("x".repeat(5000));
    await until(() => messages.length === 3, "the echoes");
    expect(messages[1]).toBe("echo:ping ✓");
    expect(messages[2]).toBe(`echo:${"x".repeat(5000)}`);

    const seen = dev.upgrades[before]!;
    expect(seen.url).toBe("/?token=abc123");
    expect(seen.headers["sec-websocket-protocol"]).toBe("vite-hmr");
    expect(seen.headers.upgrade?.toLowerCase()).toBe("websocket");
    expect(seen.headers.host).toBe(`127.0.0.1:${dev.port}`);

    ws.close();
    await wsClosed;
  });

  it("forwards the request head as sent, with Host and Origin pointed at the target", async () => {
    const before = dev.upgrades.length;
    const reply = await upgrade(proxy.url, "/raw?x=1&y=%20z", {
      Origin: proxy.url,
      "Sec-WebSocket-Protocol": "vite-hmr",
      "Sec-WebSocket-Extensions": "permessage-deflate; client_max_window_bits",
      Cookie: "session=1; theme=dark",
      "X-Odd-CASE": "kept",
    });
    toClose.push(reply.socket!);
    expect(reply.status).toBe(101);
    expect(reply.headers["sec-websocket-protocol"]).toBe("vite-hmr");
    expect(reply.headers["x-dev-server"]).toBe("fixture");

    const seen = dev.upgrades[before]!;
    expect(seen.url).toBe("/raw?x=1&y=%20z");
    expect(seen.headers.host).toBe(`127.0.0.1:${dev.port}`);
    expect(seen.headers.origin).toBe(dev.origin);
    expect(seen.headers.connection).toBe("Upgrade");
    expect(seen.headers["sec-websocket-extensions"]).toBe("permessage-deflate; client_max_window_bits");
    expect(seen.headers.cookie).toBe("session=1; theme=dark");
    // Casing as the client wrote it.
    expect(seen.rawHeaders).toContain("X-Odd-CASE");
    expect(seen.rawHeaders).toContain("Sec-WebSocket-Protocol");
  });

  it("pipes bytes both ways untouched", async () => {
    const reply = await upgrade(proxy.url, "/raw");
    const socket = reply.socket!;
    toClose.push(socket);
    // Not valid WebSocket frames on purpose: the proxy must not look inside.
    const sent = randomBytes(300_000);
    const echoed = readBytes(socket, sent.length);
    for (let i = 0; i < sent.length; i += 70_000) socket.write(sent.subarray(i, i + 70_000));
    const got = await echoed;
    expect(got.length).toBe(sent.length);
    expect(sha(got)).toBe(sha(sent));
  });

  it("accepts the page's host as `localhost` too", async () => {
    const before = dev.upgrades.length;
    const reply = await upgrade(proxy.url, "/raw", { Host: `localhost:${proxy.port}`, Origin: `http://localhost:${proxy.port}` });
    toClose.push(reply.socket!);
    expect(reply.status).toBe(101);
    expect(dev.upgrades[before]!.headers.host).toBe(`127.0.0.1:${dev.port}`);
    expect(dev.upgrades[before]!.headers.origin).toBe(dev.origin);
  });

  it("connects to a dev server at `localhost` while the process is too busy to notice for a moment", async () => {
    const local = await startProxy({ target: `http://localhost:${dev.port}` });
    // `localhost` has two addresses and the dev server is on the first; the process is busy right after connecting.
    const lookup = vi.spyOn(dns, "lookup").mockImplementation(((_host: string, _options: unknown, done: (e: null, all: dns.LookupAddress[]) => void) => {
      setImmediate(() => {
        done(null, [
          { address: "127.0.0.1", family: 4 },
          { address: "::1", family: 6 },
        ]);
        const until = Date.now() + 500;
        while (Date.now() < until);
      });
    }) as unknown as typeof dns.lookup);
    try {
      const reply = await upgrade(local.url, "/raw");
      toClose.push(reply.socket!);
      expect(lookup).toHaveBeenCalled();
      expect(reply.status).toBe(101);
    } finally {
      lookup.mockRestore();
      await local.close();
    }
  });

  it("does not vouch for another site's WebSocket: its Origin and Host reach the dev server as sent", async () => {
    let before = dev.upgrades.length;
    const cross = await upgrade(proxy.url, "/raw", { Origin: "http://evil.example" });
    toClose.push(cross.socket!);
    expect(dev.upgrades[before]!.headers.origin).toBe("http://evil.example");
    expect(dev.upgrades[before]!.headers.host).toBe(`127.0.0.1:${proxy.port}`);

    // DNS rebinding: a foreign name that resolves to this machine.
    before = dev.upgrades.length;
    const rebound = await upgrade(proxy.url, "/raw", { Host: `evil.example:${proxy.port}`, Origin: `http://evil.example:${proxy.port}` });
    toClose.push(rebound.socket!);
    expect(dev.upgrades[before]!.headers.origin).toBe(`http://evil.example:${proxy.port}`);
    expect(dev.upgrades[before]!.headers.host).toBe(`evil.example:${proxy.port}`);
  });

  it("relays the dev server's refusal", async () => {
    const reply = await upgrade(proxy.url, "/reject", { Origin: proxy.url });
    expect(reply.status).toBe(403);
    expect(reply.headers["x-why"]).toBe("origin");
    expect(reply.body).toBe("no\n");
    expect(reply.socket).toBeUndefined();
  });

  it("refuses upgrades in its own namespace without asking the dev server", async () => {
    const before = dev.upgrades.length;
    const reply = await upgrade(proxy.url, "/__inspa/ws");
    expect(reply.status).toBe(404);
    expect(dev.upgrades.length).toBe(before);
  });

  it("upgradeHead keeps repeated headers and the header order", () => {
    const head = upgradeHead(
      {
        method: "GET",
        url: "/hmr",
        headers: { host: "127.0.0.1:4000", origin: "http://127.0.0.1:4000" },
        rawHeaders: ["Host", "127.0.0.1:4000", "Upgrade", "websocket", "Cookie", "a=1", "Origin", "http://127.0.0.1:4000", "Cookie", "b=2"],
      },
      new URL("http://localhost:5173"),
    );
    expect(head).toBe("GET /hmr HTTP/1.1\r\nHost: localhost:5173\r\nUpgrade: websocket\r\nCookie: a=1\r\nOrigin: http://localhost:5173\r\nCookie: b=2\r\n\r\n");
  });
});

describe("the dev server stops and comes back", () => {
  it("closes proxied sockets, answers 502 while it is down, and connects again afterwards", async () => {
    const own = new DevServer();
    await own.start();
    const p = await startProxy({ target: own.origin, root: "/app" });
    try {
      const url = p.url.replace("http:", "ws:");
      const first = connect(`${url}/hmr`, "vite-hmr");
      await first.opened;
      const raw = await upgrade(p.url, "/raw");
      const rawClosed = closed(raw.socket!);

      await own.stop();
      // Both kinds of client see their connection end; nothing hangs half-open.
      await first.closed;
      await rawClosed;

      const down = await upgrade(p.url, "/raw");
      expect(down.status).toBe(502);
      expect(down.body).toContain("could not reach the dev server");
      await expect(connect(`${url}/hmr`, "vite-hmr").opened).rejects.toThrow();

      // Same port, as a restarted dev server would take: a new connection goes through, no proxy restart.
      await own.start();
      const again = connect(`${url}/hmr`, "vite-hmr");
      await again.opened;
      again.ws.send("back");
      await until(() => again.messages.includes("echo:back"), "the echo after the restart");
      again.ws.close();
      await again.closed;
    } finally {
      await p.close();
      await own.stop();
    }
  });

  it("the browser going away closes the dev server's side, and closing the proxy drops what is open", async () => {
    const own = new DevServer();
    await own.start();
    const p = await startProxy({ target: own.origin, root: "/app" });
    try {
      const gone = await upgrade(p.url, "/raw");
      await until(() => own.sockets.size === 1, "the dev server's socket");
      gone.socket!.destroy();
      await until(() => own.sockets.size === 0, "the dev server's socket to close");

      const kept = await upgrade(p.url, "/raw");
      const keptClosed = closed(kept.socket!);
      await until(() => own.sockets.size === 1, "the second socket");
      await p.close();
      await keptClosed;
      await until(() => own.sockets.size === 0, "the dev server's sockets to close with the proxy");
    } finally {
      await p.close();
      await own.stop();
    }
  });
});

describe("event streams through the proxy", () => {
  /** Open `/events` like an EventSource; `chunks` fills as the proxy delivers them. */
  function openStream(base: string): Promise<{ res: IncomingMessage; req: http.ClientRequest; chunks: string[]; ended: Promise<void> }> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        `${base}/events`,
        { agent: false, headers: { Accept: "text/event-stream", "Sec-Fetch-Dest": "empty", "Accept-Encoding": "gzip, br" } },
        (res) => {
          const chunks: string[] = [];
          res.on("data", (c: Buffer) => chunks.push(c.toString()));
          const ended = new Promise<void>((done) => {
            res.on("end", () => done());
            res.on("error", () => done());
            res.on("close", () => done());
          });
          resolve({ res, req, chunks, ended });
        },
      );
      req.on("error", reject);
      req.end();
    });
  }

  it("delivers the headers before any event, then each event as it is sent, unchanged", async () => {
    const before = dev.streams.size;
    // Resolves on the response headers alone: the dev server has sent no event yet.
    const { res, req, chunks } = await openStream(proxy.url);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/event-stream; charset=utf-8");
    expect(res.headers["cache-control"]).toBe("no-cache, no-transform");
    expect(res.headers["content-length"]).toBeUndefined();
    expect(res.headers["content-encoding"]).toBeUndefined();
    await until(() => dev.streams.size === before + 1, "the stream to reach the dev server");
    expect(chunks).toEqual([]);

    // One event at a time: each must arrive while the stream is open and the next is not sent yet.
    const events = [`{"action":"sync","hash":"a1"}`, `<html><head><title>not a page</title></head></html>`, `{"action":"built","hash":"b2"}`];
    for (const [i, data] of events.entries()) {
      dev.emit(data);
      await until(() => chunks.join("").endsWith(`data: ${data}\n\n`), `event ${i + 1}`);
      expect(chunks.length).toBe(i + 1);
    }
    const body = chunks.join("");
    expect(body).toBe(events.map((d) => `data: ${d}\n\n`).join(""));
    expect(body).not.toContain(SCRIPT_TAG);

    // The page closes its EventSource: the dev server's side closes too.
    const closedBefore = dev.streamClosed;
    req.destroy();
    await until(() => dev.streamClosed === closedBefore + 1, "the dev server to see the stream close");
  });

  it("ends the stream when the dev server stops, and a new one opens when it is back", async () => {
    const own = new DevServer();
    await own.start();
    const p = await startProxy({ target: own.origin, root: "/app" });
    try {
      const first = await openStream(p.url);
      own.emit("one");
      await until(() => first.chunks.join("") === "data: one\n\n", "the first event");
      await own.stop();
      await first.ended;

      await own.start();
      const second = await openStream(p.url);
      await until(() => own.streams.size === 1, "the new stream");
      own.emit("two");
      await until(() => second.chunks.join("") === "data: two\n\n", "an event after the restart");
      second.req.destroy();
    } finally {
      await p.close();
      await own.stop();
    }
  });

  it("isEventStream reads the media type only", () => {
    expect(isEventStream("text/event-stream")).toBe(true);
    expect(isEventStream(" Text/Event-Stream; charset=utf-8")).toBe(true);
    expect(isEventStream("text/event-streams")).toBe(false);
    expect(isEventStream("text/html")).toBe(false);
    expect(isEventStream(undefined)).toBe(false);
  });
});

describe("quietDesignReloads", () => {
  const reload = (path: string) => textFrame(JSON.stringify({ type: "full-reload", path }));
  it("a new design's files don't reload the app they were copied from; its own changes still do", () => {
    const root = mkdtempSync(join(tmpdir(), "inspa-quiet-"));
    try {
      const quiet = (path: string) => !quietDesignReloads(reload(path), root).includes("full-reload");
      expect(quiet("/.inspa/worktrees/designs/new-design/index.html")).toBe(true);
      expect(quiet("/index.html")).toBe(false);
      expect(quiet("*")).toBe(false);
      mkdirSync(join(root, ".inspa/worktrees/designs/new-design"), { recursive: true });
      expect(quiet("*")).toBe(true);
      expect(quietDesignReloads(reload("*"), root)).toHaveLength(reload("*").length);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
