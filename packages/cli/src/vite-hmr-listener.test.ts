import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import type { AppSignal } from "./proxy/app-signals.js";
import { listenToViteHmr, viteHmrSocketUrl, type ViteHmrListener } from "./vite-hmr-listener.js";

const open: Array<{ close(): void }> = [];
afterEach(() => {
  for (const o of open.splice(0)) o.close();
});

async function viteLike(port = 0) {
  const wss = new WebSocketServer({ port, handleProtocols: (p) => (p.has("vite-hmr") ? "vite-hmr" : false) });
  await once(wss, "listening");
  const clients: Array<{ socket: WebSocket; url: string; protocol: string }> = [];
  wss.on("connection", (socket, req) => {
    clients.push({ socket, url: req.url ?? "", protocol: socket.protocol });
    socket.send(JSON.stringify({ type: "connected" }));
  });
  open.push({ close: () => wss.close() });
  return { wss, clients, port: (wss.address() as AddressInfo).port };
}

const until = async (ok: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("viteHmrSocketUrl", () => {
  it("is the dev server's own host, port and base path, as ws or wss", () => {
    expect(viteHmrSocketUrl("http://localhost:5173")).toBe("ws://localhost:5173/");
    expect(viteHmrSocketUrl("http://127.0.0.1:5173/app?x=1#y")).toBe("ws://127.0.0.1:5173/app/");
    expect(viteHmrSocketUrl("https://localhost:5173/")).toBe("wss://localhost:5173/");
  });
});

describe("listenToViteHmr (#1763)", () => {
  it("opens a vite-hmr socket and hands each JSON message over as an hmr signal", async () => {
    const server = await viteLike();
    const signals: AppSignal[] = [];
    const l: ViteHmrListener = listenToViteHmr({ devUrl: `http://127.0.0.1:${server.port}/`, onSignal: (s) => signals.push(s) });
    open.push(l);
    await until(() => signals.length === 1);
    expect(server.clients[0]).toMatchObject({ url: "/", protocol: "vite-hmr" });
    const error = { type: "error", err: { message: "Unexpected token", loc: { file: "/p/src/App.tsx", line: 60, column: 13 } } };
    server.clients[0]!.socket.send(JSON.stringify(error));
    server.clients[0]!.socket.send("not json");
    server.clients[0]!.socket.send(JSON.stringify({ type: "update", updates: [] }));
    await until(() => signals.length === 3);
    expect(signals).toEqual([
      { kind: "hmr", via: "vite", message: { type: "connected" } },
      { kind: "hmr", via: "vite", message: error },
      { kind: "hmr", via: "vite", message: { type: "update", updates: [] } },
    ]);
  });

  it("opens the socket again after the dev server closed it, and stops on close()", async () => {
    const server = await viteLike();
    const signals: AppSignal[] = [];
    const l = listenToViteHmr({ devUrl: `http://127.0.0.1:${server.port}`, onSignal: (s) => signals.push(s), retryMs: 20 });
    await until(() => server.clients.length === 1);
    server.clients[0]!.socket.close();
    await until(() => server.clients.length === 2);
    l.close();
    await new Promise((r) => setTimeout(r, 100));
    expect(server.clients).toHaveLength(2);
    expect(server.clients[1]!.socket.readyState).not.toBe(1);
  });

  it("keeps trying while the dev server is not up yet, and a listener that throws does not stop it", async () => {
    const probe = await viteLike();
    const port = probe.port;
    probe.wss.close();
    await once(probe.wss, "close");
    const seen: AppSignal[] = [];
    const l = listenToViteHmr({
      devUrl: `http://127.0.0.1:${port}`,
      retryMs: 20,
      onSignal: (s) => {
        seen.push(s);
        throw new Error("listener broke");
      },
    });
    open.push(l);
    await new Promise((r) => setTimeout(r, 80));
    const server = await viteLike(port);
    await until(() => seen.length === 1);
    server.clients[0]!.socket.send(JSON.stringify({ type: "full-reload" }));
    await until(() => seen.length === 2);
  });
});
