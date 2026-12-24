import { describe, expect, it } from "vitest";
import { createWsTextTap, hmrKind, redirectRoute } from "./app-signals.js";

const HEAD = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Protocol: vite-hmr\r\n\r\n";

/** One server → client frame (unmasked unless `mask`), any length. */
function frame(payload: Buffer | string, opts: { opcode?: number; fin?: boolean; rsv1?: boolean; mask?: boolean } = {}): Buffer {
  const body = Buffer.from(payload);
  const b0 = (opts.fin === false ? 0 : 0x80) | (opts.rsv1 ? 0x40 : 0) | (opts.opcode ?? 1);
  const m = opts.mask ? 0x80 : 0;
  let head: Buffer;
  if (body.length < 126) head = Buffer.from([b0, m | body.length]);
  else if (body.length < 65536) head = Buffer.from([b0, m | 126, body.length >> 8, body.length & 0xff]);
  else {
    head = Buffer.alloc(10);
    head[0] = b0;
    head[1] = m | 127;
    head.writeUInt32BE(0, 2);
    head.writeUInt32BE(body.length, 6);
  }
  if (!opts.mask) return Buffer.concat([head, body]);
  const key = Buffer.from([1, 2, 3, 4]);
  const masked = Buffer.from(body);
  for (let i = 0; i < masked.length; i++) masked[i]! ^= key[i % 4]!;
  return Buffer.concat([head, key, masked]);
}

function tapped(max?: number) {
  const texts: string[] = [];
  const statuses: number[] = [];
  const feed = createWsTextTap((t) => texts.push(t), { ...(max ? { max } : {}), onOpen: (s) => statuses.push(s) });
  return { texts, statuses, feed };
}

describe("the hot-reload socket tap (FR-8, #442)", () => {
  it("skips the 101 and reads the text messages, in one chunk with the head", () => {
    const { texts, statuses, feed } = tapped();
    feed(Buffer.concat([Buffer.from(HEAD), frame('{"type":"connected"}'), frame('{"type":"error","err":{}}')]));
    expect(statuses).toEqual([101]);
    expect(texts).toEqual(['{"type":"connected"}', '{"type":"error","err":{}}']);
  });

  it("reads the same bytes fed one at a time, with a 16-bit length and joined fragments", () => {
    const { texts, feed } = tapped();
    const long = JSON.stringify({ type: "error", err: { message: "x".repeat(1000) } });
    const bytes = Buffer.concat([Buffer.from(HEAD), frame(long), frame('{"a":', { fin: false }), frame("1}", { opcode: 0 })]);
    for (const b of bytes) feed(Buffer.from([b]));
    expect(texts).toEqual([long, '{"a":1}']);
  });

  it("skips binary, compressed and too big messages without keeping them, and reads on after", () => {
    const { texts, feed } = tapped(100);
    feed(Buffer.from(HEAD));
    feed(frame(Buffer.from([1, 2, 3]), { opcode: 2 }));
    feed(frame("compressed", { rsv1: true }));
    const big = frame("y".repeat(70_000));
    feed(big.subarray(0, 5000));
    feed(big.subarray(5000));
    feed(frame("ok"));
    expect(texts).toEqual(["ok"]);
  });

  it("passes over ping frames, unmasks a masked frame, and stops at a close", () => {
    const { texts, feed } = tapped();
    feed(Buffer.concat([Buffer.from(HEAD), frame("", { opcode: 9 }), frame("masked", { mask: true }), frame("", { opcode: 8 }), frame("after")]));
    expect(texts).toEqual(["masked"]);
  });

  it("reads nothing after an answer that is not 101", () => {
    const { texts, statuses, feed } = tapped();
    feed(Buffer.from("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n"));
    feed(frame("never"));
    expect(statuses).toEqual([403]);
    expect(texts).toEqual([]);
  });
});

describe("hmrKind", () => {
  it("knows Vite's, Next's and webpack-dev-server's sockets, and no other", () => {
    expect(hmrKind({ url: "/?token=abc", headers: { "sec-websocket-protocol": "vite-hmr" } })).toBe("vite");
    expect(hmrKind({ url: "/_next/webpack-hmr?id=1", headers: {} })).toBe("next");
    expect(hmrKind({ url: "/_next/hmr?id=1", headers: {} })).toBe("next");
    expect(hmrKind({ url: "/ws", headers: {} })).toBe("webpack");
    expect(hmrKind({ url: "/api/chat", headers: { "sec-websocket-protocol": "chat" } })).toBeNull();
  });
});

describe("redirectRoute", () => {
  it("is the path and query on the proxy, or null for another origin", () => {
    expect(redirectRoute("/login?next=%2Fsettings", "/settings", "127.0.0.1:4000")).toBe("/login?next=%2Fsettings");
    expect(redirectRoute("login", "/account/settings", "127.0.0.1:4000")).toBe("/account/login");
    expect(redirectRoute("http://127.0.0.1:4000/sign-in", "/settings", "127.0.0.1:4000")).toBe("/sign-in");
    expect(redirectRoute("https://id.example.com/authorize", "/settings", "127.0.0.1:4000")).toBeNull();
  });
});
