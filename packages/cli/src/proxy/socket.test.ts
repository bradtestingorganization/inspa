/**
 * #1632: the early script points a hot-reload socket that names the dev server's own port at the
 * proxy. Run as the page runs it: the source text alone, in a context of its own.
 */
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { socketRewriteSource } from "./socket.js";

/** A page at `href` with a `WebSocket` that only records the URL it was given. */
function pageAt(href: string, target = "http://127.0.0.1:8080") {
  class FakeSocket {
    static OPEN = 1;
    url: string;
    protocols: unknown;
    constructor(url: string, protocols?: unknown) {
      this.url = String(url);
      this.protocols = protocols;
    }
  }
  const u = new URL(href);
  const window = { WebSocket: FakeSocket as unknown, location: { href, protocol: u.protocol, host: u.host, hostname: u.hostname, port: u.port } };
  vm.runInNewContext(socketRewriteSource(new URL(target)), { window, URL });
  const open = (url: string, protocols?: unknown) => new (window.WebSocket as new (u: string, p?: unknown) => FakeSocket)(url, protocols);
  return { window, open, FakeSocket };
}

describe("the hot-reload socket rewrite (#1632)", () => {
  it("opens webpack-dev-server's socket on the proxy, as the client computes it (dev server's port, page's host name)", () => {
    const { open } = pageAt("http://127.0.0.1:53586/");
    // webpack-dev-server 5: `hostname=0.0.0.0&port=8080` in the client's query, 0.0.0.0 replaced by location.hostname.
    expect(open("ws://127.0.0.1:8080/ws").url).toBe("ws://127.0.0.1:53586/ws");
    expect(open("ws://localhost:8080/ws?token=1").url).toBe("ws://127.0.0.1:53586/ws?token=1");
    expect(open("ws://0.0.0.0:8080/ws").url).toBe("ws://127.0.0.1:53586/ws");
    expect(open("ws://[::1]:8080/sockjs-node").url).toBe("ws://127.0.0.1:53586/sockjs-node");
  });

  it("leaves every other socket alone: another port, another host, and one already on the page's own host", () => {
    const { open } = pageAt("http://127.0.0.1:53586/");
    expect(open("ws://127.0.0.1:4000/api").url).toBe("ws://127.0.0.1:4000/api");
    expect(open("wss://realtime.example.com:8080/ws").url).toBe("wss://realtime.example.com:8080/ws");
    expect(open("ws://127.0.0.1:53586/_next/webpack-hmr").url).toBe("ws://127.0.0.1:53586/_next/webpack-hmr");
    expect(open("not a url at all").url).toBe("not a url at all");
  });

  it("a dev server on a host name of its own (Create React App on localhost:3000)", () => {
    const { open } = pageAt("http://127.0.0.1:60001/", "http://localhost:3000");
    expect(open("ws://localhost:3000/ws").url).toBe("ws://127.0.0.1:60001/ws");
  });

  it("an https page gets wss", () => {
    const { open } = pageAt("https://app.local:8443/");
    expect(open("ws://app.local:8080/ws").url).toBe("wss://app.local:8443/ws");
  });

  it("keeps protocols, instanceof, the constants and subclasses", () => {
    const { window, open, FakeSocket } = pageAt("http://127.0.0.1:53586/");
    const ws = open("ws://127.0.0.1:8080/ws", ["a"]);
    expect(ws.protocols).toEqual(["a"]);
    expect(ws).toBeInstanceOf(FakeSocket);
    const Wrapped = window.WebSocket as typeof FakeSocket;
    expect(ws instanceof Wrapped).toBe(true);
    expect(Wrapped.OPEN).toBe(1);
    class Sub extends Wrapped {
      sub = true;
    }
    const s = new Sub("ws://127.0.0.1:8080/ws");
    expect([s.sub, s.url, s instanceof Sub]).toEqual([true, "ws://127.0.0.1:53586/ws", true]);
  });

  it("does nothing on a page served by the dev server itself, and wraps once", () => {
    const direct = pageAt("http://127.0.0.1:8080/");
    expect(direct.window.WebSocket).toBe(direct.FakeSocket);
    const proxied = pageAt("http://127.0.0.1:53586/");
    const once = proxied.window.WebSocket;
    vm.runInNewContext(socketRewriteSource(new URL("http://127.0.0.1:8080")), { window: proxied.window, URL });
    expect(proxied.window.WebSocket).toBe(once);
  });
});
