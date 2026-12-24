// @vitest-environment happy-dom
// @vitest-environment-options {"url": "http://127.0.0.1:53586/invoices"}
/**
 * #950: in proxy mode the early script fires `inspa:hot-update` on the dev server's rebuilds, so the overlay's
 * frame-error dedupe starts over and a page that still throws posts again. Run as the page runs it: the source text
 * alone, then the overlay's real frame-error feature.
 */
import type { OverlayContext } from "@inspa/overlay/context";
import { installFrameErrorWith } from "@inspa/overlay/features/frame-error";
import type { OverlayToUiMessage } from "@inspa/overlay/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HOT_UPDATE_EVENT, hotUpdateTapSource, SERVER_UPDATE_EVENT } from "./hot-update-tap.js";

const ORIGIN = "http://127.0.0.1:53586";

/** A WebSocket or EventSource that only says what the test makes it receive. */
class FakeChannel extends EventTarget {
  static OPEN = 1;
  url: string;
  protocols: unknown;
  constructor(url: string, protocols?: unknown) {
    super();
    this.url = String(url);
    this.protocols = protocols;
  }
  receive(message: unknown): void {
    this.dispatchEvent(new MessageEvent("message", { data: typeof message === "string" ? message : JSON.stringify(message) }));
  }
}
class FakeSocket extends FakeChannel {
  sent: unknown[] = [];
  send(data: unknown): void {
    this.sent.push(data);
  }
}
class FakeSource extends FakeChannel {}

const w = window as unknown as Record<string, unknown>;
let posted: OverlayToUiMessage[];
let hotUpdates: number;
let dispose: (() => void) | undefined;
const countHotUpdates = () => hotUpdates++;

/** Opens a channel the way the dev server's client does, after the early script wrapped the constructors. */
const open = (url: string, protocols?: unknown): FakeChannel => new (w.WebSocket as new (u: string, p?: unknown) => FakeChannel)(url, protocols);
const openSource = (url: string): FakeChannel => new (w.EventSource as new (u: string) => FakeChannel)(url);

/** The same TypeError from the same place, as a chunk webpack serves (no `?t=` that changes on an update). */
function throwSame(): void {
  const error = new TypeError("items is undefined");
  error.stack = `TypeError: items is undefined\n    at InvoiceTable (${ORIGIN}/_next/static/chunks/app/invoices/page.js:120:13)`;
  window.dispatchEvent(
    new ErrorEvent("error", {
      error,
      message: "Uncaught TypeError: items is undefined",
      filename: `${ORIGIN}/_next/static/chunks/app/invoices/page.js`,
      lineno: 120,
      colno: 13,
    }),
  );
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  w.WebSocket = FakeSocket;
  w.EventSource = FakeSource;
  delete w.__inspaHotUpdateTap;
  new Function(hotUpdateTapSource())();
  posted = [];
  hotUpdates = 0;
  window.addEventListener(HOT_UPDATE_EVENT, countHotUpdates);
  const ctx = { win: window, post: (message: OverlayToUiMessage) => posted.push(message), parentOrigin: "http://127.0.0.1:4400" } as unknown as OverlayContext;
  const feature = installFrameErrorWith(ctx, { resolve: async () => null, selfUrl: "/__inspa/overlay/" });
  dispose = () => feature.dispose?.();
});

afterEach(() => {
  dispose?.();
  window.removeEventListener(HOT_UPDATE_EVENT, countHotUpdates);
});

describe("inspa:hot-update in proxy mode (FR-8, #950)", () => {
  it("a Next rebuild makes an identical throw post again, once; what the socket says on connect does not", async () => {
    const ws = open(`ws://127.0.0.1:53586/_next/webpack-hmr`);
    // The dev server's client listens after the socket is made, and runs the rebuilt code when `built` comes.
    ws.addEventListener("message", (e) => {
      if (JSON.parse((e as MessageEvent).data as string).action === "built") throwSame();
    });
    throwSame();
    throwSame();
    await flush();
    expect(posted.filter((m) => m.type === "inspa:frame-error")).toHaveLength(1);
    ws.receive({ action: "sync", hash: "a1", errors: [], warnings: [] });
    throwSame();
    await flush();
    expect(hotUpdates).toBe(0);
    expect(posted.filter((m) => m.type === "inspa:frame-error")).toHaveLength(1);
    // The rebuild: the overlay forgets before the new code throws, so that throw posts, once.
    ws.receive({ action: "building" });
    ws.receive({ action: "built", hash: "b2", errors: [], warnings: [] });
    throwSame();
    await flush();
    expect(hotUpdates).toBe(1);
    expect(posted.filter((m) => m.type === "inspa:frame-error")).toHaveLength(2);
    expect(posted.at(-1)).toMatchObject({ type: "inspa:frame-error", message: "TypeError: items is undefined" });
  });

  it("fires once per rebuild that ran: webpack-dev-server's invalid then ok, Vite's update, webpack-hot-middleware's stream", () => {
    const wds = open("ws://127.0.0.1:53586/ws");
    for (const m of [{ type: "hot" }, { type: "hash", data: "a" }, { type: "ok" }]) wds.receive(m);
    expect(hotUpdates).toBe(0);
    wds.receive({ type: "invalid" });
    wds.receive({ type: "still-ok" });
    expect(hotUpdates).toBe(0);
    wds.receive({ type: "invalid" });
    wds.receive({ type: "errors", data: ["Module not found"] });
    expect(hotUpdates).toBe(0);
    wds.receive({ type: "invalid" });
    wds.receive({ type: "hash", data: "b" });
    wds.receive({ type: "ok" });
    wds.receive({ type: "ok" });
    expect(hotUpdates).toBe(1);

    const vite = open("ws://127.0.0.1:53586/?token=t", ["vite-hmr"]);
    vite.receive({ type: "connected" });
    vite.receive({ type: "update", updates: [{ type: "js-update", path: "/src/App.tsx" }] });
    expect(hotUpdates).toBe(2);

    const sse = openSource("/__webpack_hmr");
    sse.receive("💓");
    sse.receive({ action: "sync", errors: [] });
    sse.receive({ action: "building" });
    sse.receive({ action: "built", errors: [{ message: "boom" }] });
    expect(hotUpdates).toBe(2);
    sse.receive({ action: "building" });
    sse.receive({ action: "built", errors: [] });
    expect(hotUpdates).toBe(3);
  });

  it("Next 16: messages name their kind `type`, and Server Components rendered again are told apart", () => {
    const heard: string[] = [];
    const hear = (e: Event) => void heard.push(e.type);
    for (const name of [HOT_UPDATE_EVENT, SERVER_UPDATE_EVENT]) window.addEventListener(name, hear);
    const ws = open("ws://127.0.0.1:53586/_next/webpack-hmr");
    ws.receive({ type: "turbopack-connected", data: { sessionId: 1 } });
    ws.receive({ type: "turbopack-message", data: [{ type: "partial" }] });
    expect(heard).toEqual([HOT_UPDATE_EVENT]);
    ws.receive({ type: "serverComponentChanges", hash: "2" });
    expect(heard).toEqual([HOT_UPDATE_EVENT, SERVER_UPDATE_EVENT, HOT_UPDATE_EVENT]);
    for (const name of [HOT_UPDATE_EVENT, SERVER_UPDATE_EVENT]) window.removeEventListener(name, hear);
  });

  it("Next on webpack: a second `building` waits for the first update to be in, so the page's refresh is never left waiting", () => {
    const ws = open("ws://127.0.0.1:53586/_next/webpack-hmr") as FakeSocket;
    // What Next's client does (hot-reloader-app.js): one promise per `building`, and only the last one is resolved.
    let resolveLast = () => {};
    const waiting: boolean[] = [];
    ws.addEventListener("message", (e) => {
      if (JSON.parse((e as MessageEvent).data as string).action !== "building") return;
      const i = waiting.push(true) - 1;
      resolveLast = () => (waiting[i] = false);
    });
    const applied = () => {
      resolveLast();
      ws.send(JSON.stringify({ event: "client-hmr-latency" }));
    };
    ws.receive({ action: "building" });
    ws.receive({ action: "built", hash: "a", errors: [] });
    ws.receive({ action: "building" }); // before the first is in
    applied();
    expect(waiting).toEqual([false]);
    expect(ws.sent).toHaveLength(1);
    ws.receive({ action: "building" });
    applied();
    expect(waiting).toEqual([false, false]);
  });

  it("Turbopack: a turbopack-message makes an identical throw post again, once; building, built and sync fire nothing", async () => {
    const ws = open(`ws://127.0.0.1:53586/_next/webpack-hmr`);
    // Next's client applies a Turbopack update when its turbopack-message comes (Next 15.5 hot-reloader-app.js).
    ws.addEventListener("message", (e) => {
      if (JSON.parse((e as MessageEvent).data as string).action === "turbopack-message") throwSame();
    });
    throwSame();
    await flush();
    expect(posted.filter((m) => m.type === "inspa:frame-error")).toHaveLength(1);
    // What the socket says on connect, in the order hot-reloader-turbopack.js sends it.
    ws.receive({ action: "turbopack-connected", data: { sessionId: 1 } });
    ws.receive({ action: "sync", errors: [], warnings: [], hash: "", versionInfo: {} });
    // A compile that changed nothing in this page (a server-only change): building then built, no update.
    ws.receive({ action: "building" });
    ws.receive({ action: "built", hash: "1", errors: [], warnings: [] });
    throwSame();
    await flush();
    expect(hotUpdates).toBe(0);
    expect(posted.filter((m) => m.type === "inspa:frame-error")).toHaveLength(1);
    // A compile with an update for this page: the overlay forgets as the update comes, so the throw posts, once.
    ws.receive({ action: "building" });
    ws.receive({ action: "turbopack-message", data: [{ resource: { path: "app/invoices/page.tsx", headers: {} }, type: "partial", instruction: {} }] });
    ws.receive({ action: "built", hash: "2", errors: [], warnings: [] });
    throwSame();
    await flush();
    expect(hotUpdates).toBe(1);
    expect(posted.filter((m) => m.type === "inspa:frame-error")).toHaveLength(2);
    // An empty update list ran nothing.
    ws.receive({ action: "turbopack-message", data: [] });
    expect(hotUpdates).toBe(1);
  });

  it("Next webpack: a rebuild whose hash did not move ran nothing and fires nothing", () => {
    const ws = open(`ws://127.0.0.1:53586/_next/webpack-hmr`);
    ws.receive({ action: "sync", hash: "a1", errors: [], warnings: [] });
    ws.receive({ action: "building" });
    ws.receive({ action: "built", hash: "a1", errors: [], warnings: [] });
    expect(hotUpdates).toBe(0);
    ws.receive({ action: "building" });
    ws.receive({ action: "built", hash: "b2", errors: [], warnings: [] });
    expect(hotUpdates).toBe(1);
    ws.receive({ action: "building" });
    ws.receive({ action: "built", hash: "b2", errors: [], warnings: [] });
    expect(hotUpdates).toBe(1);
    // A broken edit, then its revert: the page never ran the broken hash, so the revert to b2 runs nothing.
    ws.receive({ action: "building" });
    ws.receive({ action: "built", hash: "c3", errors: ["./app/page.tsx:1:1\nboom"], warnings: [] });
    ws.receive({ action: "building" });
    ws.receive({ action: "built", hash: "b2", errors: [], warnings: [] });
    expect(hotUpdates).toBe(1);
    ws.receive({ action: "building" });
    ws.receive({ action: "built", hash: "d4", errors: [], warnings: [] });
    expect(hotUpdates).toBe(2);
  });

  it("leaves the app's own sockets alone, and the wrapped constructors behave as the real ones", () => {
    const own = open("ws://127.0.0.1:53586/api/live");
    own.receive({ action: "building" });
    own.receive({ action: "built", errors: [] });
    own.receive({ type: "update" });
    const elsewhere = openSource("/events");
    elsewhere.receive({ action: "building" });
    elsewhere.receive({ action: "built", errors: [] });
    expect(hotUpdates).toBe(0);
    expect(own).toBeInstanceOf(w.WebSocket as typeof FakeSocket);
    expect(own).toBeInstanceOf(FakeSocket);
    expect((w.WebSocket as typeof FakeSocket).OPEN).toBe(1);
    expect(own.url).toBe("ws://127.0.0.1:53586/api/live");
    // Run twice (a second early script): still one event per rebuild.
    new Function(hotUpdateTapSource())();
    const ws = open("ws://127.0.0.1:53586/_next/webpack-hmr");
    ws.receive({ action: "building" });
    ws.receive({ action: "built", errors: [] });
    expect(hotUpdates).toBe(1);
  });
});
