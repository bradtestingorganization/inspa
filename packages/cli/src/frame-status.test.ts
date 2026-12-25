import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { type DaemonEvent, DaemonEventSchema, type FrameStatusChangedEvent } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEventBus } from "./event-bus.js";
import { configSignInRoutes, createFrameStatus, type FrameStatusTracker, isSignInRoute, probeTcp, routePath, workspaceFrames } from "./frame-status.js";
import { type ProxyHandle, startProxy } from "./proxy/index.js";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** One unmasked text frame (server → client). */
function textFrame(text: string): Buffer {
  const payload = Buffer.from(text);
  const head = payload.length < 126 ? Buffer.from([0x81, payload.length]) : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff]);
  return Buffer.concat([head, payload]);
}

/**
 * A stand-in dev server, no real app: `/settings` answers 302 to `/login` until `signedIn`, every other page is HTML,
 * and a WebSocket upgrade is a hot-reload socket that sends what `broadcast` is given.
 */
class FakeApp {
  server!: Server;
  port = 0;
  signedIn = false;
  sockets = new Set<Duplex>();
  hmr = new Set<Duplex>();
  streams = new Set<http.ServerResponse>();

  get origin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      if (req.url === "/settings" && !this.signedIn) {
        res.writeHead(302, { Location: "/login" });
        res.end();
        return;
      }
      // The same redirect written as the dev server's own absolute address, with where to come back to.
      if (req.url === "/settings?abs=1" && !this.signedIn) {
        res.writeHead(302, { Location: `${this.origin}/login?next=%2Fsettings` });
        res.end();
        return;
      }
      // webpack-hot-middleware's event stream: its heartbeat, then whatever `event` is given.
      if (req.url === "/__webpack_hmr") {
        res.writeHead(200, { "Content-Type": "text/event-stream;charset=utf-8", "Cache-Control": "no-cache" });
        res.write("\n");
        res.write("data: \uD83D\uDC93\n\n");
        this.streams.add(res);
        res.on("close", () => this.streams.delete(res));
        return;
      }
      // An identity provider on another origin, and other origins that are no sign-in.
      if (req.url === "/settings?sso=1" && !this.signedIn) {
        res.writeHead(302, { Location: "https://accounts.example.com/oauth/authorize?client_id=ledgerly&redirect_uri=%2Fsettings" });
        res.end();
        return;
      }
      if (req.url === "/settings?away=1") {
        res.writeHead(302, { Location: "https://example.com/pricing" });
        res.end();
        return;
      }
      if (req.url === "/settings?ftp=1") {
        res.writeHead(302, { Location: "ftp://accounts.example.com/login" });
        res.end();
        return;
      }
      if (req.url === "/elsewhere") {
        res.writeHead(302, { Location: "https://id.example.com/login" });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<!doctype html><html><head></head><body>page</body></html>");
    });
    this.server.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
    });
    this.server.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
      socket.on("error", () => socket.destroy());
      const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}${WS_GUID}`).digest("base64");
      const protocol = (req.headers["sec-websocket-protocol"] ?? "").split(",")[0]!.trim();
      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          ...(protocol ? [`Sec-WebSocket-Protocol: ${protocol}`] : []),
          "",
          "",
        ].join("\r\n"),
      );
      socket.write(textFrame(JSON.stringify({ type: "connected" })));
      // A page's close frame is answered with one and the socket is closed, as a WebSocket server does.
      socket.on("data", (chunk: Buffer) => {
        if ((chunk[0]! & 0x0f) === 8) socket.end(Buffer.from([0x88, 0x00]));
      });
      this.hmr.add(socket);
      this.sockets.add(socket);
      socket.on("close", () => {
        this.hmr.delete(socket);
        this.sockets.delete(socket);
      });
    });
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.port, "127.0.0.1", () => resolve());
    });
    this.port = (this.server.address() as AddressInfo).port;
  }

  broadcast(message: unknown): void {
    for (const s of this.hmr) s.write(textFrame(JSON.stringify(message)));
  }

  /** One event on every `/__webpack_hmr` stream, split across two writes as a stream may arrive. */
  event(message: unknown): void {
    const text = `data: ${JSON.stringify(message)}\n\n`;
    for (const r of this.streams) {
      r.write(text.slice(0, 7));
      r.write(text.slice(7));
    }
  }

  /** Stop like a killed dev server: the port is freed and every connection is dropped. */
  async stop(): Promise<void> {
    const closed = new Promise<void>((resolve) => this.server.close(() => resolve()));
    for (const socket of this.sockets) socket.destroy();
    await closed;
  }
}

async function until(check: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** A Vite client's hot-reload socket through the proxy; resolves once it is open. */
async function viteSocket(proxy: ProxyHandle): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${proxy.port}/?token=t`, "vite-hmr");
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("socket failed")), { once: true });
  });
  return ws;
}

/** A frame's navigation through the proxy (no redirect following, as the browser sees each hop). */
const navigate = (proxy: ProxyHandle, route: string, dest = "iframe") =>
  fetch(`${proxy.url}${route}`, { redirect: "manual", headers: { "sec-fetch-dest": dest } });

let app: FakeApp;
let proxy: ProxyHandle;
let tracker: FrameStatusTracker;
let events: DaemonEvent[];
let root: string;
let overlayDir: string;
const TAKEN = "2026-11-29T02:00:00.000Z";

const frameEvents = () => events.filter((e): e is FrameStatusChangedEvent => e.type === "frames.status.changed");
const buildEvents = () => events.filter((e) => e.type === "project.build.changed");

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-frame-status-"));
  mkdirSync(path.join(root, ".inspa"));
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "InvoiceTable.tsx"), "export {};\n");
  writeFileSync(
    path.join(root, ".inspa", "workspace.json"),
    JSON.stringify({
      schemaVersion: 2,
      screens: [
        { id: "settings", route: "/settings", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
        { id: "invoices", route: "/invoices", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
        { id: "main-invoices", route: "/invoices", viewport: "desktop", x: 0, y: 900, w: 1280, h: 800, branch: "main" },
      ],
    }),
  );
  overlayDir = mkdtempSync(path.join(tmpdir(), "inspa-frame-status-overlay-"));
  writeFileSync(path.join(overlayDir, "client.js"), "export function installOverlay() {}\n");
  writeFileSync(path.join(overlayDir, "client.bundle.js"), "export function installOverlay() {}\n");
  app = new FakeApp();
  await app.start();
  const bus = createEventBus();
  events = [];
  bus.subscribe((f) => events.push(f.event));
  const target = app.origin;
  tracker = createFrameStatus({
    events: bus,
    root,
    takenAt: (route) => (routePath(route) === "/invoices" ? TAKEN : undefined),
    probe: () => probeTcp(target),
    probeDelayMs: 50,
  });
  proxy = await startProxy({ target, root, overlayDir, onAppSignal: tracker.signal });
});

afterEach(async () => {
  tracker.close();
  await proxy.close();
  await app.stop().catch(() => undefined);
  rmSync(root, { recursive: true, force: true });
  rmSync(overlayDir, { recursive: true, force: true });
});

describe("sign-in (FR-8, #442)", () => {
  it("/settings answering 302 to /login sets the /settings frame to sign-in { from, to }, and back to live once signed in", async () => {
    const res = await navigate(proxy, "/settings");
    expect(res.status).toBe(302);
    await until(() => frameEvents().length > 0, "a frame status");
    await tracker.idle();
    expect(frameEvents()).toEqual([{ type: "frames.status.changed", frameId: "settings", status: { kind: "sign-in", from: "/settings", to: "/login" } }]);
    for (const e of events) expect(DaemonEventSchema.safeParse(e).success).toBe(true);
    // The login page itself is not the frame's route; signing in and loading /settings again is.
    await navigate(proxy, "/login");
    app.signedIn = true;
    await navigate(proxy, "/settings");
    await until(() => frameEvents().length > 1, "live again");
    expect(frameEvents()[1]).toEqual({ type: "frames.status.changed", frameId: "settings", status: { kind: "live" } });
  });

  it("reads a redirect to the dev server's own absolute address as the proxy's route, query kept", async () => {
    await navigate(proxy, "/settings?abs=1");
    await until(() => frameEvents().length > 0, "a frame status");
    expect(frameEvents()).toEqual([
      { type: "frames.status.changed", frameId: "settings", status: { kind: "sign-in", from: "/settings?abs=1", to: "/login?next=%2Fsettings" } },
    ]);
  });

  it("a 302 to another origin's /oauth/authorize sets sign-in with the provider, and back to live once signed in (#951)", async () => {
    const res = await navigate(proxy, "/settings?sso=1");
    expect(res.status).toBe(302);
    await until(() => frameEvents().length > 0, "a frame status");
    await tracker.idle();
    expect(frameEvents()).toEqual([
      {
        type: "frames.status.changed",
        frameId: "settings",
        status: {
          kind: "sign-in",
          from: "/settings?sso=1",
          to: "/oauth/authorize?client_id=ledgerly&redirect_uri=%2Fsettings",
          provider: "https://accounts.example.com",
        },
      },
    ]);
    for (const e of events) expect(DaemonEventSchema.safeParse(e).success).toBe(true);
    app.signedIn = true;
    await navigate(proxy, "/settings");
    await until(() => frameEvents().length > 1, "live again");
    expect(frameEvents()[1]).toEqual({ type: "frames.status.changed", frameId: "settings", status: { kind: "live" } });
  });

  it("keeps a provider's path alone when its query is longer than a route can be (#951)", async () => {
    tracker.signal({
      kind: "redirect",
      from: "/settings",
      to: null,
      status: 302,
      provider: "https://accounts.example.com",
      offsite: `/oauth/authorize?state=${"x".repeat(2100)}`,
    });
    await tracker.idle();
    expect(frameEvents()).toEqual([
      {
        type: "frames.status.changed",
        frameId: "settings",
        status: { kind: "sign-in", from: "/settings", to: "/oauth/authorize", provider: "https://accounts.example.com" },
      },
    ]);
  });

  it("leaves out another origin's page that is no sign-in, and a redirect to a scheme other than http or https (#951)", async () => {
    await navigate(proxy, "/settings?away=1");
    await navigate(proxy, "/settings?ftp=1");
    await tracker.idle();
    expect(frameEvents()).toEqual([]);
  });

  it("leaves out a script's fetch, a route no frame shows, and a provider's sign-in for a route no frame shows", async () => {
    await navigate(proxy, "/settings", "empty");
    await navigate(proxy, "/elsewhere");
    await navigate(proxy, "/invoices");
    await tracker.idle();
    expect(frameEvents()).toEqual([]);
  });
});

describe("client-side sign-in redirects (FR-8, #951)", () => {
  const nav = (frameId: string, from: string, to: string) => tracker.report({ frameId, status: { kind: "navigated", from, to } });

  it("a pushState from a frame's page to /login sets that frame to sign-in { from, to }, and moving on from it sets it back to live", async () => {
    expect(await nav("invoices", "/invoices", "/login?next=%2Finvoices")).toEqual({ kind: "sign-in", from: "/invoices", to: "/login?next=%2Finvoices" });
    // Only the frame that went: the other frames of the route are untouched.
    expect(tracker.status("main-invoices")).toBeUndefined();
    // Still on a sign-in step (a second factor): no change.
    expect(await nav("invoices", "/login?next=%2Finvoices", "/login/verify")).toEqual({ kind: "sign-in", from: "/invoices", to: "/login?next=%2Finvoices" });
    // Signed in: the app sends it back.
    expect(await nav("invoices", "/login/verify", "/invoices")).toEqual({ kind: "live" });
    expect(frameEvents().map((e) => [e.frameId, e.status])).toEqual([
      ["invoices", { kind: "sign-in", from: "/invoices", to: "/login?next=%2Finvoices" }],
      ["invoices", { kind: "live" }],
    ]);
    for (const e of events) expect(DaemonEventSchema.safeParse(e).success).toBe(true);
  });

  it("other client-side moves change nothing; a state frame takes it; unknown frames and a snapshot don't", async () => {
    expect(await nav("invoices", "/invoices", "/customers")).toEqual({ kind: "live" });
    expect(await nav("settings", "/login", "/auth/callback")).toEqual({ kind: "live" });
    expect(await nav("invoices~state-empty", "/invoices", "/sign-in")).toEqual({ kind: "sign-in", from: "/invoices", to: "/sign-in" });
    expect(await nav("nope", "/invoices", "/login")).toBeNull();
    await app.stop();
    await navigate(proxy, "/invoices");
    await until(() => tracker.status("invoices")?.kind === "snapshot", "snapshot");
    await tracker.idle();
    expect(await nav("invoices", "/invoices", "/login")).toMatchObject({ kind: "snapshot" });
  });
});

describe("snapshot (FR-8, #442)", () => {
  it("stopping the fake app sets every frame to snapshot { reason: app-stopped } with its last picture's time, and live once it is back", async () => {
    const ws = await viteSocket(proxy);
    await app.stop();
    await until(() => frameEvents().length >= 2, "snapshots");
    await tracker.idle();
    expect(frameEvents()).toEqual([
      { type: "frames.status.changed", frameId: "settings", status: { kind: "snapshot", reason: "app-stopped" } },
      { type: "frames.status.changed", frameId: "invoices", status: { kind: "snapshot", reason: "app-stopped", takenAt: TAKEN } },
    ]);
    ws.close();
    await app.start();
    await navigate(proxy, "/invoices");
    await until(() => frameEvents().length >= 4, "live again");
    expect(
      frameEvents()
        .slice(2)
        .map((e) => [e.frameId, e.status.kind]),
    ).toEqual([
      ["settings", "live"],
      ["invoices", "live"],
    ]);
  });

  it("a request the stopped app refuses is app-stopped too, with no hot-reload socket open", async () => {
    await app.stop();
    const res = await navigate(proxy, "/invoices");
    expect(res.status).toBe(502);
    await until(() => frameEvents().length >= 2, "snapshots");
    expect(frameEvents().every((e) => e.status.kind === "snapshot" && e.status.reason === "app-stopped")).toBe(true);
  });

  it("a hot-reload socket the dev server drops while it still answers is relay-lost", async () => {
    const ws = await viteSocket(proxy);
    for (const s of app.hmr) s.destroy();
    await until(() => frameEvents().length >= 2, "snapshots");
    expect(frameEvents()[1]).toEqual({
      type: "frames.status.changed",
      frameId: "invoices",
      status: { kind: "snapshot", reason: "relay-lost", takenAt: TAKEN },
    });
    ws.close();
  });

  it("a page closing its own hot-reload socket is not a lost relay", async () => {
    const ws = await viteSocket(proxy);
    ws.close();
    await until(() => app.hmr.size === 0, "the socket to close");
    await new Promise((r) => setTimeout(r, 150));
    await tracker.idle();
    expect(frameEvents()).toEqual([]);
  });
});

describe("build broken (FR-8, #442)", () => {
  it("a Vite HMR error payload heard by two frames is one project.build.changed { ok: false } with file and line, and no frame status", async () => {
    const a = await viteSocket(proxy);
    const b = await viteSocket(proxy);
    const got: string[] = [];
    a.addEventListener("message", (e) => got.push(String(e.data)));
    await until(() => app.hmr.size === 2, "two sockets");
    const payload = {
      type: "error",
      err: {
        message: 'Transform failed: Expected ";"',
        stack: "",
        id: path.join(root, "src/InvoiceTable.tsx"),
        frame: "",
        loc: { file: path.join(root, "src/InvoiceTable.tsx"), line: 42, column: 7 },
      },
    };
    app.broadcast(payload);
    await until(() => buildEvents().length > 0 && got.some((m) => m.includes('"error"')), "the build event");
    await new Promise((r) => setTimeout(r, 50));
    expect(buildEvents()).toEqual([
      { type: "project.build.changed", ok: false, message: 'Transform failed: Expected ";"', source: { file: "src/InvoiceTable.tsx", line: 42, column: 8 } },
    ]);
    expect(frameEvents()).toEqual([]);
    // The page still got Vite's payload byte for byte.
    expect(JSON.parse(got.find((m) => m.includes('"error"'))!)).toEqual(payload);
    app.broadcast({ type: "update", updates: [] });
    await until(() => buildEvents().length > 1, "fixed");
    await new Promise((r) => setTimeout(r, 50));
    expect(buildEvents()).toEqual([buildEvents()[0], { type: "project.build.changed", ok: true }]);
    expect(tracker.build()).toEqual({ ok: true });
    a.close();
    b.close();
  });
});

describe("crashed (FR-8, #442)", () => {
  const crash = (file = "src/InvoiceTable.tsx") =>
    ({ kind: "crashed", message: "TypeError: items is undefined", source: { file, line: 42, column: 13 }, stack: "" }) as const;

  it("sets the frame the editor reports crashed, keeping a source only when it is a file of the project", async () => {
    expect(await tracker.report({ frameId: "invoices", status: crash() })).toEqual(crash());
    expect(await tracker.report({ frameId: "settings", status: crash("../../etc/passwd") })).toEqual({
      kind: "crashed",
      message: "TypeError: items is undefined",
      stack: "",
    });
    expect(await tracker.report({ frameId: "main-invoices", status: crash() })).toBeNull();
    expect(frameEvents().map((e) => [e.frameId, e.status])).toEqual([
      ["invoices", crash()],
      ["settings", { kind: "crashed", message: "TypeError: items is undefined", stack: "" }],
    ]);
    for (const e of events) expect(DaemonEventSchema.safeParse(e).success).toBe(true);
    expect(tracker.all().map((e) => e.frameId)).toEqual(["invoices", "settings"]);
  });

  it("takes reports for the editor's state frames of a screen (spread states, sizes, themes, pins), not for other ids (#951)", async () => {
    for (const id of ["invoices~state-empty", "invoices~size-768", "invoices~theme-dark", "invoices~pin-modal", "invoices~state-empty~size-768"]) {
      expect(await tracker.report({ frameId: id, status: crash() })).toEqual(crash());
      expect(tracker.status(id)).toEqual(crash());
      expect(await tracker.report({ frameId: id, status: { kind: "live" } })).toEqual({ kind: "live" });
    }
    expect(tracker.status("invoices")).toBeUndefined();
    for (const id of ["invoices~", "invoices~other-x", "invoices-copy", "main-invoices~state-empty", "nope~state-empty"]) {
      expect(await tracker.report({ frameId: id, status: crash() })).toBeNull();
    }
    for (const e of events) expect(DaemonEventSchema.safeParse(e).success).toBe(true);
  });

  it("a live report never clears a sign-in or a snapshot, and a frame on a snapshot keeps it when its page throws", async () => {
    await navigate(proxy, "/settings");
    await until(() => frameEvents().length > 0, "sign-in");
    await tracker.idle();
    expect(await tracker.report({ frameId: "settings", status: { kind: "live" } })).toMatchObject({ kind: "sign-in" });
    await app.stop();
    await navigate(proxy, "/invoices");
    await until(() => tracker.status("invoices")?.kind === "snapshot", "snapshot");
    await tracker.idle();
    const before = frameEvents().length;
    expect(await tracker.report({ frameId: "invoices", status: crash() })).toMatchObject({ kind: "snapshot", reason: "app-stopped" });
    expect(await tracker.report({ frameId: "invoices", status: { kind: "live" } })).toMatchObject({ kind: "snapshot" });
    expect(frameEvents()).toHaveLength(before);
  });

  it("Vite's full reload clears every crash; its fallback reload does not", async () => {
    await tracker.report({ frameId: "invoices", status: crash() });
    await tracker.report({ frameId: "settings", status: crash() });
    const ws = await viteSocket(proxy);
    await until(() => app.hmr.size === 1, "the socket");
    app.broadcast({ type: "full-reload", path: "*", ifFallback: true });
    app.broadcast({ type: "connected" });
    await new Promise((r) => setTimeout(r, 100));
    expect(tracker.all()).toHaveLength(2);
    app.broadcast({ type: "full-reload", path: "*" });
    await until(() => tracker.all().length === 0, "cleared");
    expect(
      frameEvents()
        .slice(-2)
        .map((e) => [e.frameId, e.status.kind]),
    ).toEqual([
      ["invoices", "live"],
      ["settings", "live"],
    ]);
    ws.close();
  });

  it("a Vite hot update clears only the crashes thrown in a file it updated", async () => {
    mkdirSync(path.join(root, "src", "other"), { recursive: true });
    writeFileSync(path.join(root, "src", "other", "Chart.tsx"), "export {};\n");
    await tracker.report({ frameId: "invoices", status: crash() });
    await tracker.report({ frameId: "settings", status: crash("src/other/Chart.tsx") });
    const hmr = (updates: unknown[]) => tracker.signal({ kind: "hmr", via: "vite", message: { type: "update", updates } });
    // A stylesheet, or another module, says nothing about the crash: the overlay might not post it again.
    hmr([{ type: "css-update", path: "/src/InvoiceTable.tsx", acceptedPath: "/src/InvoiceTable.tsx", timestamp: 1 }]);
    hmr([{ type: "js-update", path: "/src/App.tsx", acceptedPath: "/src/App.tsx", timestamp: 1 }]);
    expect(tracker.all()).toHaveLength(2);
    hmr([{ type: "js-update", path: "/src/InvoiceTable.tsx", acceptedPath: "/src/InvoiceTable.tsx", timestamp: 2 }]);
    expect(tracker.status("invoices")).toBeUndefined();
    expect(tracker.status("settings")).toMatchObject({ kind: "crashed" });
    // Next's and webpack-dev-server's results with no build start on their socket clear nothing (they come on connecting).
    tracker.signal({ kind: "hmr", via: "next", message: { action: "built", errors: [] } });
    tracker.signal({ kind: "hmr", via: "webpack", message: { type: "ok" } });
    expect(tracker.status("settings")).toMatchObject({ kind: "crashed" });
    expect(frameEvents().at(-1)).toEqual({ type: "frames.status.changed", frameId: "invoices", status: { kind: "live" } });
  });

  it("buildMessage (the plugin path's own Vite socket, #1763) sets the build status and clears no crash", async () => {
    const seen: DaemonEvent[] = [];
    const t = createFrameStatus({ events: { publish: (e) => (seen.push(e), { kind: "event", seq: 1, at: "", event: e }) }, root });
    await t.report({ frameId: "invoices", status: crash() });
    t.buildMessage("vite", {
      type: "error",
      err: { message: "Unexpected token", loc: { file: path.join(root, "src/InvoiceTable.tsx"), line: 60, column: 13 } },
    });
    expect(t.build()).toEqual({ ok: false, message: "Unexpected token", source: { file: "src/InvoiceTable.tsx", line: 60, column: 14 } });
    expect(seen.at(-1)).toMatchObject({ type: "project.build.changed", ok: false });
    // Vite's update after the fix: the build is fixed, and the crash stays (no page ran code from this socket).
    t.buildMessage("vite", { type: "update", updates: [{ type: "js-update", path: "/src/InvoiceTable.tsx", acceptedPath: "/src/InvoiceTable.tsx" }] });
    expect(t.build()).toEqual({ ok: true });
    expect(t.status("invoices")).toMatchObject({ kind: "crashed" });
    t.buildMessage("vite", { type: "connected" });
    expect(t.build()).toEqual({ ok: true });
  });

  it("with the Vite plugin, a change to the file a crash was thrown in clears it, unless the crash came just before", async () => {
    let clock = 10_000;
    const seen: DaemonEvent[] = [];
    const t = createFrameStatus({
      events: { publish: (e) => (seen.push(e), { kind: "event", seq: 1, at: "", event: e }) },
      root,
      now: () => clock,
      fileChangeWindowMs: 300,
    });
    mkdirSync(path.join(root, "src", "other"), { recursive: true });
    writeFileSync(path.join(root, "src", "other", "Chart.tsx"), "export {};\n");
    await t.report({ frameId: "invoices", status: crash() });
    await t.report({ frameId: "settings", status: crash("src/other/Chart.tsx") });
    clock += 1000;
    // Another file, or a crash with no file, says nothing about this one.
    t.filesChanged(["src/App.tsx"]);
    expect(t.all()).toHaveLength(2);
    t.filesChanged(["src/InvoiceTable.tsx", "src/App.tsx"]);
    expect(t.status("invoices")).toBeUndefined();
    expect(t.status("settings")).toMatchObject({ kind: "crashed" });
    expect(seen.at(-1)).toEqual({ type: "frames.status.changed", frameId: "invoices", status: { kind: "live" } });
    // The page threw again 100 ms before the change was heard: that report is the page after the change, so it stays.
    await t.report({ frameId: "invoices", status: crash() });
    clock += 100;
    t.filesChanged(["src/InvoiceTable.tsx"]);
    expect(t.status("invoices")).toMatchObject({ kind: "crashed" });
    // The same crash posted again counts as new: it is still thrown.
    clock += 1000;
    await t.report({ frameId: "invoices", status: crash() });
    clock += 100;
    t.filesChanged(["src/InvoiceTable.tsx"]);
    expect(t.status("invoices")).toMatchObject({ kind: "crashed" });
    clock += 1000;
    t.filesChanged(["src/InvoiceTable.tsx"]);
    expect(t.status("invoices")).toBeUndefined();
    await t.report({ frameId: "settings", status: { kind: "crashed", message: "Error: no file", stack: "" } });
    clock += 1000;
    t.filesChanged(["src/other/Chart.tsx"]);
    expect(t.status("settings")).toMatchObject({ kind: "crashed", message: "Error: no file" });
    for (const e of seen) expect(DaemonEventSchema.safeParse(e).success).toBe(true);
    t.close();
  });
});

describe("webpack rebuilds (FR-8, #950)", () => {
  const crash = {
    kind: "crashed",
    message: "TypeError: items is undefined",
    source: { file: "src/InvoiceTable.tsx", line: 42, column: 13 },
    stack: "",
  } as const;
  const moduleError = { message: "Module not found: Can't resolve './Missing'", moduleName: "./src/InvoiceTable.tsx", loc: "3:1-28" };

  /** A hot-reload socket at `path` through the proxy; resolves once it is open. */
  async function socketAt(path: string): Promise<WebSocket> {
    const ws = new WebSocket(`ws://127.0.0.1:${proxy.port}${path}`);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("socket failed")), { once: true });
    });
    return ws;
  }

  /** Lets the messages sent so far reach the tracker (the proxy reads them off the socket). */
  const settle = async () => {
    await new Promise((r) => setTimeout(r, 100));
    await tracker.idle();
  };

  it("Next: a connect-time sync clears nothing; an error then a rebuild clears the build and the crash", async () => {
    await tracker.report({ frameId: "invoices", status: crash });
    const ws = await socketAt("/_next/webpack-hmr");
    await until(() => app.hmr.size === 1, "the socket");
    app.broadcast({ action: "sync", hash: "a1", errors: [], warnings: [], versionInfo: {} });
    await settle();
    expect(tracker.status("invoices")).toEqual(crash);
    // A rebuild that fails ran nothing: the build breaks, the crash stays.
    app.broadcast({ action: "building" });
    app.broadcast({ action: "built", hash: "b2", errors: [moduleError], warnings: [] });
    await until(() => !tracker.build().ok, "the broken build");
    expect(tracker.build()).toMatchObject({ ok: false, source: { file: "src/InvoiceTable.tsx", line: 3, column: 1 } });
    expect(tracker.status("invoices")).toEqual(crash);
    app.broadcast({ action: "building" });
    app.broadcast({ action: "built", hash: "c3", errors: [], warnings: [] });
    await until(() => tracker.status("invoices") === undefined, "the crash cleared");
    expect(tracker.build()).toEqual({ ok: true });
    expect(frameEvents().at(-1)).toEqual({ type: "frames.status.changed", frameId: "invoices", status: { kind: "live" } });
    expect(buildEvents().map((e) => (e as { ok: boolean }).ok)).toEqual([false, true]);
    ws.close();
  });

  it("webpack-dev-server: a connect-time ok clears nothing; invalid then errors breaks the build, invalid then ok clears both", async () => {
    await tracker.report({ frameId: "invoices", status: crash });
    await tracker.report({ frameId: "settings", status: crash });
    const ws = await socketAt("/ws");
    await until(() => app.hmr.size === 1, "the socket");
    for (const m of [{ type: "hot" }, { type: "liveReload" }, { type: "hash", data: "a1" }, { type: "ok" }]) app.broadcast(m);
    await settle();
    expect(tracker.all()).toHaveLength(2);
    app.broadcast({ type: "invalid" });
    app.broadcast({ type: "hash", data: "b2" });
    app.broadcast({ type: "errors", data: [moduleError] });
    await until(() => !tracker.build().ok, "the broken build");
    expect(tracker.all()).toHaveLength(2);
    app.broadcast({ type: "invalid" });
    app.broadcast({ type: "hash", data: "c3" });
    app.broadcast({ type: "ok" });
    await until(() => tracker.all().length === 0, "the crashes cleared");
    expect(tracker.build()).toEqual({ ok: true });
    // A rebuild that emitted nothing new (`still-ok`) ran no code: the crash stays.
    await tracker.report({ frameId: "invoices", status: crash });
    app.broadcast({ type: "invalid" });
    app.broadcast({ type: "still-ok" });
    await settle();
    expect(tracker.status("invoices")).toEqual(crash);
    // A second ok with no build before it (another socket connecting, a reconnect) is not a rebuild either.
    await tracker.report({ frameId: "invoices", status: crash });
    app.broadcast({ type: "ok" });
    await settle();
    expect(tracker.status("invoices")).toEqual(crash);
    ws.close();
  });

  it("webpack-hot-middleware's /__webpack_hmr stream: a connect-time sync clears nothing, an error then a rebuild clears both", async () => {
    await tracker.report({ frameId: "invoices", status: crash });
    const ctrl = new AbortController();
    const res = await fetch(`${proxy.url}/__webpack_hmr`, { signal: ctrl.signal, headers: { accept: "text/event-stream" } });
    expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
    const body = res.body!.getReader();
    const received: string[] = [];
    void (async () => {
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await body.read().catch(() => ({ done: true, value: undefined }));
        if (done) return;
        received.push(decoder.decode(value, { stream: true }));
      }
    })();
    await until(() => app.streams.size === 1, "the stream");
    app.event({ action: "sync", hash: "a1", errors: [], warnings: [] });
    await settle();
    expect(tracker.status("invoices")).toEqual(crash);
    app.event({ action: "building" });
    app.event({ action: "built", hash: "b2", errors: [moduleError], warnings: [] });
    await until(() => !tracker.build().ok, "the broken build");
    expect(tracker.status("invoices")).toEqual(crash);
    app.event({ action: "building" });
    app.event({ action: "built", hash: "c3", errors: [], warnings: [] });
    await until(() => tracker.status("invoices") === undefined, "the crash cleared");
    expect(tracker.build()).toEqual({ ok: true });
    // The page got the stream unchanged, heartbeat included.
    await until(() => received.join("").includes('"c3"'), "the relayed events");
    expect(received.join("")).toContain("data: \uD83D\uDC93\n\n");
    ctrl.abort();
  });

  it("Next with Turbopack: connect clears nothing, a broken build keeps the crash, an update clears it and its built clears nothing", async () => {
    await tracker.report({ frameId: "invoices", status: crash });
    const ws = await socketAt("/_next/webpack-hmr");
    await until(() => app.hmr.size === 1, "the socket");
    // What hot-reloader-turbopack.js (Next 15.5) says on connect: turbopack-connected, then sync with hash "".
    app.broadcast({ action: "turbopack-connected", data: { sessionId: 7 } });
    app.broadcast({ action: "sync", errors: [], warnings: [], hash: "", versionInfo: {}, debug: {}, devIndicator: {} });
    await settle();
    expect(tracker.status("invoices")).toEqual(crash);
    // A compile that broke: Turbopack holds the updates back and says built with formatIssue's text.
    const issue = { message: "./src/InvoiceTable.tsx:3:1\nModule not found: Can't resolve './Missing'\n" };
    app.broadcast({ action: "building" });
    app.broadcast({ action: "built", hash: "1", errors: [issue], warnings: [] });
    await until(() => !tracker.build().ok, "the broken build");
    expect(tracker.build()).toMatchObject({ ok: false, source: { file: "src/InvoiceTable.tsx", line: 3, column: 1 } });
    expect(tracker.status("invoices")).toEqual(crash);
    // A compile that changed nothing in the page (a server-only change): building then built, no update.
    app.broadcast({ action: "building" });
    app.broadcast({ action: "built", hash: "2", errors: [], warnings: [] });
    await until(() => tracker.build().ok, "the fixed build");
    expect(tracker.status("invoices")).toEqual(crash);
    // The fix reaches the page as a turbopack-message: that clears the crash.
    app.broadcast({ action: "building" });
    app.broadcast({ action: "turbopack-message", data: [{ resource: { path: "src/InvoiceTable.tsx", headers: {} }, type: "partial", instruction: {} }] });
    await until(() => tracker.status("invoices") === undefined, "the crash cleared");
    // The page throws again and the overlay posts it: the built that follows the update must not clear it.
    await tracker.report({ frameId: "invoices", status: crash });
    app.broadcast({ action: "built", hash: "3", errors: [], warnings: [] });
    await settle();
    expect(tracker.status("invoices")).toEqual(crash);
    ws.close();
  });

  it("Next webpack: a rebuild whose hash did not move clears nothing", () => {
    void tracker.report({ frameId: "invoices", status: crash });
    return tracker
      .idle()
      .then(() => {
        tracker.signal({ kind: "hmr", via: "next", socket: 5, message: { action: "sync", hash: "a1", errors: [] } });
        tracker.signal({ kind: "hmr", via: "next", socket: 5, message: { action: "building" } });
        tracker.signal({ kind: "hmr", via: "next", socket: 5, message: { action: "built", hash: "a1", errors: [] } });
        expect(tracker.status("invoices")).toEqual(crash);
        tracker.signal({ kind: "hmr", via: "next", socket: 5, message: { action: "building" } });
        tracker.signal({ kind: "hmr", via: "next", socket: 5, message: { action: "built", hash: "b2", errors: [] } });
        expect(tracker.status("invoices")).toBeUndefined();
        return tracker.report({ frameId: "invoices", status: crash });
      })
      .then(() => {
        // A broken edit, then its revert: the page never ran the broken hash, so the revert to b2 runs nothing.
        tracker.signal({ kind: "hmr", via: "next", socket: 5, message: { action: "building" } });
        tracker.signal({ kind: "hmr", via: "next", socket: 5, message: { action: "built", hash: "x9", errors: ["./src/InvoiceTable.tsx:1:1\nboom"] } });
        tracker.signal({ kind: "hmr", via: "next", socket: 5, message: { action: "building" } });
        tracker.signal({ kind: "hmr", via: "next", socket: 5, message: { action: "built", hash: "b2", errors: [] } });
        expect(tracker.status("invoices")).toEqual(crash);
        tracker.signal({ kind: "hmr", via: "next", socket: 5, message: { action: "building" } });
        tracker.signal({ kind: "hmr", via: "next", socket: 5, message: { action: "built", hash: "d4", errors: [] } });
        expect(tracker.status("invoices")).toBeUndefined();
        // A socket that closed forgets it was Turbopack's: a new socket with that number is read as webpack again.
        tracker.signal({ kind: "hmr", via: "next", socket: 6, message: { action: "turbopack-connected", data: {} } });
        tracker.signal({ kind: "relay-lost", via: "next", socket: 6 });
        return tracker.report({ frameId: "invoices", status: crash });
      })
      .then(() => {
        tracker.signal({ kind: "hmr", via: "next", socket: 6, message: { action: "building" } });
        tracker.signal({ kind: "hmr", via: "next", socket: 6, message: { action: "built", hash: "c3", errors: [] } });
        expect(tracker.status("invoices")).toBeUndefined();
      });
  });

  it("reads a rebuild per socket: a build started on one socket and ended on another is no rebuild, and a lost socket forgets its start", () => {
    tracker.signal({ kind: "hmr", via: "next", socket: 1, message: { action: "building" } });
    void tracker.report({ frameId: "invoices", status: crash });
    return tracker.idle().then(() => {
      tracker.signal({ kind: "hmr", via: "next", socket: 2, message: { action: "built", errors: [] } });
      expect(tracker.status("invoices")).toEqual(crash);
      tracker.signal({ kind: "relay-lost", via: "next", socket: 1 });
      tracker.signal({ kind: "hmr", via: "next", socket: 1, message: { action: "built", errors: [] } });
      expect(tracker.status("invoices")).toEqual(crash);
      // webpack-dev-server: `invalid` then `warnings` on one socket is a rebuild that ran.
      tracker.signal({ kind: "hmr", via: "webpack", socket: 3, message: { type: "invalid" } });
      tracker.signal({ kind: "hmr", via: "webpack", socket: 3, message: { type: "warnings", data: [] } });
      expect(tracker.status("invoices")).toBeUndefined();
    });
  });
});

describe("the project's own sign-in routes (FR-8, #442)", () => {
  it("reads signInRoutes from inspa.config.json, and a config it can't read gives none and a warning", () => {
    expect(configSignInRoutes(root)).toEqual([]);
    writeFileSync(path.join(root, "inspa.config.json"), JSON.stringify({ signInRoutes: ["/account/enter"] }));
    expect(configSignInRoutes(root)).toEqual(["/account/enter"]);
    expect(isSignInRoute("/account/enter/", configSignInRoutes(root))).toBe(true);
    expect(isSignInRoute("/account/enter/again", configSignInRoutes(root))).toBe(false);
    writeFileSync(path.join(root, "inspa.config.json"), "{ not json");
    const warnings: string[] = [];
    expect(configSignInRoutes(root, (m) => warnings.push(m))).toEqual([]);
    expect(warnings).toEqual([expect.stringMatching(/inspa\.config\.json/)]);
  });

  it("a page redirected to a configured sign-in route sets its frame to sign-in", async () => {
    writeFileSync(path.join(root, "inspa.config.json"), JSON.stringify({ signInRoutes: ["/account/enter"] }));
    const seen: DaemonEvent[] = [];
    const t = createFrameStatus({
      events: { publish: (e) => (seen.push(e), { kind: "event", seq: 1, at: "", event: e }) },
      root,
      signInRoutes: configSignInRoutes(root),
    });
    t.signal({ kind: "redirect", from: "/settings", to: "/account/enter?next=%2Fsettings" });
    await t.idle();
    expect(t.status("settings")).toEqual({ kind: "sign-in", from: "/settings", to: "/account/enter?next=%2Fsettings" });
    // Signed in, the page goes on to another one: it no longer needs a sign-in.
    t.signal({ kind: "redirect", from: "/settings", to: "/settings/profile", status: 307 });
    await t.idle();
    expect(t.status("settings")).toBeUndefined();
    t.close();
  });
});

describe("an app's own sockets and resets (FR-8, #442)", () => {
  it("an app's own /ws socket is not read for the build, and its server closing it is no lost relay", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${proxy.port}/ws`);
    await new Promise<void>((resolve) => ws.addEventListener("open", () => resolve(), { once: true }));
    await until(() => app.hmr.size === 1, "the socket");
    app.broadcast({ type: "errors", data: ["src/InvoiceTable.tsx:1:1 not a build"] });
    await new Promise((r) => setTimeout(r, 50));
    for (const s of app.hmr) s.destroy();
    await new Promise((r) => setTimeout(r, 200));
    await tracker.idle();
    expect(events).toEqual([]);
  });

  it("a reset connection is app-stopped only when the probe finds nothing listening", async () => {
    const seen: DaemonEvent[] = [];
    let up = true;
    const t = createFrameStatus({ events: { publish: (e) => (seen.push(e), { kind: "event", seq: 1, at: "", event: e }) }, root, probe: async () => up });
    t.signal({ kind: "unreachable", code: "ECONNRESET" });
    await t.idle();
    expect(seen).toEqual([]);
    up = false;
    t.signal({ kind: "unreachable", code: "ECONNRESET" });
    await t.idle();
    expect(seen.map((e) => e.type === "frames.status.changed" && (e as FrameStatusChangedEvent).status)).toEqual([
      { kind: "snapshot", reason: "app-stopped" },
      { kind: "snapshot", reason: "app-stopped" },
    ]);
    t.close();
  });
});

describe("routes and frames", () => {
  it("knows sign-in routes by a path segment, and a configured one", () => {
    for (const r of ["/login", "/log-in", "/signin", "/sign-in", "/users/sign_in", "/auth", "/auth/callback?code=1", "/oauth2/start", "/sso"])
      expect(isSignInRoute(r), r).toBe(true);
    for (const r of ["/", "/settings", "/author/5", "/blog/login-tips"]) expect(isSignInRoute(r), r).toBe(false);
    expect(isSignInRoute("/account/enter", ["/account/enter/"])).toBe(true);
  });

  it("matches a route on its path", () => {
    expect(routePath("/settings/?tab=1")).toBe("/settings");
    expect(routePath("x")).toBe("/x");
    expect(routePath("/")).toBe("/");
  });

  it("reads the canvas's screens without the base branch's, and the default layout with no workspace", async () => {
    expect(await workspaceFrames(root)).toEqual([
      { id: "settings", route: "/settings" },
      { id: "invoices", route: "/invoices" },
    ]);
    const empty = mkdtempSync(path.join(tmpdir(), "inspa-frame-status-empty-"));
    try {
      expect(await workspaceFrames(empty)).toEqual([{ id: "s1", route: "/" }]);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
