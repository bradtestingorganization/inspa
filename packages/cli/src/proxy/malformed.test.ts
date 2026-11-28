/**
 * #1722: no request a local program can send ends the proxy (and with it the whole `inspa` process).
 * Every case goes over a raw socket to the real proxy in front of a real dev server, then checks the
 * status line, whether anything reached the dev server, and that the proxy still answers the next request.
 */
import http, { type Server } from "node:http";
import net, { type AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { REQUEST_TIMEOUT_MS, startProxy, type ProxyHandle } from "./index.js";
import { errorName, failureLine, requestProblem } from "./request-check.js";

let upstream: Server;
let upstreamPort: number;
let proxy: ProxyHandle;
/** Requests and upgrades the dev server got, as `METHOD url` (`UPGRADE url` for an upgrade). */
const seen: string[] = [];
/** Requests whose body the dev server never got whole (the connection went first), as `METHOD url`. */
const cutOff: string[] = [];
/** The proxy's `onRequestError` lines. */
const logged: string[] = [];
/** Raw dev servers started by a test, closed after it. */
const extra: net.Server[] = [];

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    req.on("close", () => {
      if (!req.complete) cutOff.push(`${req.method} ${req.url}`);
    });
    if (req.url === "/slow") {
      // A long body: the test's client goes away after the first chunk.
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.write(Buffer.alloc(1024, 1));
      const timer = setInterval(() => res.write(Buffer.alloc(64 * 1024, 2)), 5);
      res.on("close", () => clearInterval(timer));
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("error", () => {});
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString();
      const custom = req.rawHeaders.filter((_, i) => i % 2 === 0 && req.rawHeaders[i]!.toLowerCase() === "x-custom").length;
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(`ok body=${body} cookie=${req.headers.cookie ?? ""} custom=${custom}`);
    });
  });
  upstream.on("upgrade", (req, socket) => {
    seen.push(`UPGRADE ${req.url}`);
    socket.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  upstreamPort = (upstream.address() as AddressInfo).port;
  proxy = await startProxy({ target: `http://127.0.0.1:${upstreamPort}`, root: process.cwd(), onRequestError: (line) => logged.push(line) });
});

afterAll(async () => {
  await proxy.close();
  upstream.closeAllConnections();
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
});

afterEach(async () => {
  for (const s of extra.splice(0)) await new Promise<void>((resolve) => s.close(() => resolve()));
});

/** Send `bytes` on a fresh socket and collect what comes back until the proxy closes it (or `ms` pass). */
function raw(port: number, bytes: string | Buffer, opts: { ms?: number } = {}): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    const chunks: Buffer[] = [];
    const done = () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(Buffer.concat(chunks).toString("latin1"));
    };
    const timer = setTimeout(done, opts.ms ?? 1500);
    socket.on("data", (c: Buffer) => {
      chunks.push(c);
      // One complete answer is enough: the proxy may keep a healthy connection open.
      const text = Buffer.concat(chunks).toString("latin1");
      const m = /\r\ncontent-length: (\d+)\r\n[\s\S]*?\r\n\r\n/i.exec(text);
      if (m && text.length >= text.indexOf("\r\n\r\n") + 4 + Number(m[1])) done();
    });
    socket.on("error", () => {});
    socket.on("close", done);
    // Written as latin1 so every char is one byte, and the socket stays open: a half-closed client
    // makes Node drop the connection before it answers.
    socket.write(typeof bytes === "string" ? Buffer.from(bytes, "latin1") : bytes);
  });
}

/** Send `bytes` on a fresh socket and collect everything until the proxy closes it; `closed` is false if `ms` passed first. */
function rawUntilClose(port: number, bytes: string, ms = 2000): Promise<{ text: string; closed: boolean }> {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    const chunks: Buffer[] = [];
    let closed = false;
    const done = () => {
      clearTimeout(timer);
      socket.destroy();
      resolve({ text: Buffer.concat(chunks).toString("latin1"), closed });
    };
    const timer = setTimeout(done, ms);
    socket.on("data", (c: Buffer) => chunks.push(c));
    socket.on("error", () => {});
    socket.on("close", () => {
      closed = true;
      done();
    });
    socket.write(Buffer.from(bytes, "latin1"));
  });
}

/** Every status line in a stream of answers, in order. */
const statuses = (text: string): number[] => [...text.matchAll(/(?:^|\r\n)HTTP\/1\.[01] (\d{3}) /g)].map((m) => Number(m[1]));

const status = (answer: string): number | null => {
  const m = /^HTTP\/1\.[01] (\d{3})/.exec(answer);
  return m ? Number(m[1]) : null;
};

/** The proxy is alive and forwarding: a plain request gets the dev server's answer. */
async function stillServing(): Promise<void> {
  const answer = await raw(proxy.port, `GET /next HTTP/1.1\r\nHost: 127.0.0.1:${proxy.port}\r\nConnection: close\r\n\r\n`);
  expect(status(answer), answer).toBe(200);
  expect(answer).toContain("ok body=");
  expect(seen.at(-1)).toBe("GET /next");
}

describe("malformed requests (#1722)", () => {
  const P = () => proxy.port;
  const host = () => `127.0.0.1:${P()}`;
  // [name, request bytes, expected status, whether the dev server may see it, text the answer must hold]
  const cases: Array<[string, () => string, number, boolean, string?]> = [
    ["two equal Host headers", () => `GET /a HTTP/1.1\r\nHost: ${host()}\r\nHost: ${host()}\r\nConnection: close\r\n\r\n`, 400, false, "more than one Host header"],
    ["two different Host headers", () => `GET /a HTTP/1.1\r\nHost: ${host()}\r\nHost: other.example:${P()}\r\nConnection: close\r\n\r\n`, 400, false, "more than one Host header"],
    ["two Host headers in different casing", () => `GET /a HTTP/1.1\r\nhost: other.example\r\nHOST: ${host()}\r\nConnection: close\r\n\r\n`, 400, false, "more than one Host header"],
    ["two Host headers on the proxy's own URL", () => `GET /__inspa/client.js HTTP/1.1\r\nHost: ${host()}\r\nHost: x\r\nConnection: close\r\n\r\n`, 400, false],
    ["two Host headers on a POST with a body", () => `POST /a HTTP/1.1\r\nHost: ${host()}\r\nHost: x\r\nContent-Length: 3\r\nConnection: close\r\n\r\nabc`, 400, false],
    ["HTTP/1.0 with no Host", () => `GET /a HTTP/1.0\r\n\r\n`, 400, false, "no Host header"],
    ["HTTP/1.1 with no Host", () => `GET /a HTTP/1.1\r\nConnection: close\r\n\r\n`, 400, false, "no Host header"],
    ["a list of hosts in one Host header", () => `GET /a HTTP/1.1\r\nHost: ${host()}, other.example\r\nConnection: close\r\n\r\n`, 400, false, "not one host name"],
    ["a Host with a space in it", () => `GET /a HTTP/1.1\r\nHost: 127.0.0.1 :${P()}\r\nConnection: close\r\n\r\n`, 400, false, "not one host name"],
    ["a Host with a byte outside ASCII", () => `GET /a HTTP/1.1\r\nHost: 127.0.0.1\xff:${P()}\r\nConnection: close\r\n\r\n`, 400, false, "not one host name"],
    ["an absolute URL as the target", () => `GET http://other.example/a HTTP/1.1\r\nHost: ${host()}\r\nConnection: close\r\n\r\n`, 400, false, "not a path"],
    ["a malformed request line", () => `GARBAGE\r\n\r\n`, 400, false],
    ["a request line with no version (HTTP/0.9 to Node)", () => `GET /a\r\nHost: ${host()}\r\n\r\n`, 400, false, "not HTTP/1.0 or HTTP/1.1"],
    ["a NUL byte in a header value", () => `GET /a HTTP/1.1\r\nHost: ${host()}\r\nX-A: a\x00b\r\nConnection: close\r\n\r\n`, 400, false],
    ["a space in a header name", () => `GET /a HTTP/1.1\r\nHost: ${host()}\r\nBad Name: x\r\nConnection: close\r\n\r\n`, 400, false],
    ["headers over Node's size limit", () => `GET /a HTTP/1.1\r\nHost: ${host()}\r\nX-Big: ${"a".repeat(20_000)}\r\nConnection: close\r\n\r\n`, 431, false],
    ["two different Content-Length headers", () => `POST /a HTTP/1.1\r\nHost: ${host()}\r\nContent-Length: 1\r\nContent-Length: 2\r\nConnection: close\r\n\r\nab`, 400, false],
    ["Content-Length and Transfer-Encoding together", () => `POST /a HTTP/1.1\r\nHost: ${host()}\r\nContent-Length: 3\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n0\r\n\r\n`, 400, false],
    // Allowed, and forwarded (two Cookie lines go up as one, as Node's client sends them).
    ["a repeated Cookie header", () => `GET /a HTTP/1.1\r\nHost: ${host()}\r\nCookie: a=1\r\nCookie: b=2\r\nConnection: close\r\n\r\n`, 200, true, "cookie=a=1; b=2"],
    ["a repeated custom header", () => `GET /a HTTP/1.1\r\nHost: ${host()}\r\nX-Custom: 1\r\nX-Custom: 2\r\nConnection: close\r\n\r\n`, 200, true, "custom=2"],
    ["a body on a GET", () => `GET /a HTTP/1.1\r\nHost: ${host()}\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello`, 200, true, "body=hello"],
    ["OPTIONS *", () => `OPTIONS * HTTP/1.1\r\nHost: ${host()}\r\nConnection: close\r\n\r\n`, 200, true],
  ];

  it.each(cases)("%s", async (_name, request, expected, forwarded, holds) => {
    const before = seen.length;
    const answer = await raw(P(), request());
    expect(status(answer), answer.slice(0, 200)).toBe(expected);
    if (holds) expect(answer).toContain(holds);
    if (forwarded) expect(seen.length).toBe(before + 1);
    else expect(seen.slice(before)).toEqual([]);
    await stillServing();
  });

  it("an upload that breaks off halfway does not end the proxy", async () => {
    const answer = await raw(P(), `POST /upload HTTP/1.1\r\nHost: ${host()}\r\nContent-Length: 100000\r\n\r\n${"x".repeat(10)}`, { ms: 300 });
    expect(answer).toBe("");
    await stillServing();
  });

  it("a client that disconnects mid-response does not end the proxy", async () => {
    await new Promise<void>((resolve) => {
      const socket = net.connect(P(), "127.0.0.1", () => socket.write(`GET /slow HTTP/1.1\r\nHost: ${host()}\r\n\r\n`));
      socket.once("data", () => {
        socket.destroy();
        resolve();
      });
      socket.on("error", () => {});
    });
    await new Promise((r) => setTimeout(r, 50));
    await stillServing();
  });

  it("a WebSocket upgrade with two Host headers gets 400 and never reaches the dev server", async () => {
    const before = seen.length;
    const upgrade = (hosts: string) =>
      `GET /hmr HTTP/1.1\r\n${hosts}Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`;
    const answer = await raw(P(), upgrade(`Host: ${host()}\r\nHost: other.example\r\n`));
    expect(status(answer)).toBe(400);
    expect(answer).toContain("more than one Host header");
    const absolute = await raw(P(), upgrade(`Host: ${host()}\r\n`).replace("GET /hmr", "GET http://other.example/hmr"));
    expect(status(absolute)).toBe(400);
    expect(seen.slice(before)).toEqual([]);
    // A well-formed upgrade still goes through.
    const ok = await raw(P(), upgrade(`Host: ${host()}\r\n`));
    expect(status(ok)).toBe(101);
    expect(seen.at(-1)).toBe("UPGRADE /hmr");
    await stillServing();
  });

  it("an exception while relaying one response is answered 502 and logged without the request's contents", async () => {
    // A dev server whose status line Node parses but will not send on (status 099).
    const odd = net.createServer((socket) => {
      socket.once("data", () => socket.end("HTTP/1.1 099 Odd\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi"));
      socket.on("error", () => {});
    });
    extra.push(odd);
    await new Promise<void>((resolve) => odd.listen(0, "127.0.0.1", resolve));
    const lines: string[] = [];
    const other = await startProxy({ target: `http://127.0.0.1:${(odd.address() as AddressInfo).port}`, root: process.cwd(), onRequestError: (line) => lines.push(line) });
    try {
      const secret = `tok${Date.now()}`;
      const answer = await raw(other.port, `GET /x?code=${secret} HTTP/1.1\r\nHost: 127.0.0.1:${other.port}\r\nCookie: sid=${secret}\r\nConnection: close\r\n\r\n`);
      expect(status(answer)).toBe(502);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("ERR_HTTP_INVALID_STATUS_CODE");
      expect(lines[0]).not.toContain(secret);
      // Still serving: the proxy's own URL answers.
      const own = await raw(other.port, `GET /__inspa/client.js HTTP/1.1\r\nHost: 127.0.0.1:${other.port}\r\nConnection: close\r\n\r\n`);
      expect(status(own)).toBe(200);
    } finally {
      await other.close();
    }
  });

  it("an exception in the proxy's own handler is answered 500 for that request alone", async () => {
    // A `root` that throws when the client module is built from it: the proxy's own route fails.
    const secret = `sid=${Date.now()}`;
    const root = { replace: () => { throw new TypeError(`boom ${secret}`); } } as unknown as string;
    const lines: string[] = [];
    const other = await startProxy({ target: `http://127.0.0.1:${upstreamPort}`, root, onRequestError: (line) => lines.push(line) });
    try {
      const answer = await raw(other.port, `GET /__inspa/client.js HTTP/1.1\r\nHost: 127.0.0.1:${other.port}\r\nConnection: close\r\n\r\n`);
      expect(status(answer)).toBe(500);
      expect(lines).toEqual([failureLine(new TypeError(), 500)]);
      expect(lines[0]).not.toContain(secret);
      const next = await raw(other.port, `GET /next HTTP/1.1\r\nHost: 127.0.0.1:${other.port}\r\nConnection: close\r\n\r\n`);
      expect(status(next)).toBe(200);
    } finally {
      await other.close();
    }
  });

  describe("a refused request ends its connection (#1743)", () => {
    const good = (path: string) => `GET ${path} HTTP/1.1\r\nHost: ${host()}\r\n\r\n`;
    const twoHosts = (path: string) => `GET ${path} HTTP/1.1\r\nHost: ${host()}\r\nHost: other.example\r\n\r\n`;

    it("good, refused, good pipelined on one connection: only the first is forwarded, then the connection closes", async () => {
      const before = seen.length;
      const { text, closed } = await rawUntilClose(P(), good("/one") + twoHosts("/two") + good("/three"));
      expect(seen.slice(before)).toEqual(["GET /one"]);
      expect(statuses(text), text).toEqual([200, 400]);
      expect(text).toMatch(/HTTP\/1\.1 400 [^\r]*\r\n(?:[^\r]+\r\n)*connection: close\r\n/i);
      expect(text).toContain("ok body=");
      expect(closed).toBe(true);
      await stillServing();
    });

    it("a refused request first: nothing behind it is forwarded, a POST with a body included", async () => {
      const before = seen.length;
      const post = `POST /four HTTP/1.1\r\nHost: ${host()}\r\nContent-Length: 5\r\n\r\nhello`;
      const { text, closed } = await rawUntilClose(P(), `GET /a HTTP/1.1\r\n\r\n` + post + good("/five"));
      expect(statuses(text), text).toEqual([400]);
      expect(seen.slice(before)).toEqual([]);
      expect(closed).toBe(true);
      await stillServing();
    });

    it("an upgrade pipelined behind a refused request is not forwarded", async () => {
      const before = seen.length;
      const upgrade = `GET /hmr HTTP/1.1\r\nHost: ${host()}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`;
      const { text, closed } = await rawUntilClose(P(), good("/six") + twoHosts("/seven") + upgrade);
      expect(seen.slice(before)).toEqual(["GET /six"]);
      expect(statuses(text), text).toEqual([200, 400]);
      expect(closed).toBe(true);
      await stillServing();
    });

    it("good requests pipelined on one connection are all forwarded and answered, in order", async () => {
      const before = seen.length;
      const { text } = await rawUntilClose(P(), good("/p1") + good("/p2") + good("/p3").replace("\r\n\r\n", "\r\nConnection: close\r\n\r\n"));
      expect(seen.slice(before)).toEqual(["GET /p1", "GET /p2", "GET /p3"]);
      expect(statuses(text)).toEqual([200, 200, 200]);
    });
  });

  describe("a request must arrive within the request timeout (#1743)", () => {
    it("is 60 s by default, not Node's 300 s", () => {
      expect(REQUEST_TIMEOUT_MS).toBe(60_000);
      expect(proxy.server.requestTimeout).toBe(REQUEST_TIMEOUT_MS);
      expect(proxy.server.headersTimeout).toBeLessThanOrEqual(REQUEST_TIMEOUT_MS);
    });

    it("a body dripped in a byte at a time is cut off with 408, and the dev server's request is aborted", async () => {
      const short = await startProxy({ target: `http://127.0.0.1:${upstreamPort}`, root: process.cwd(), requestTimeoutMs: 400 });
      try {
        const started = Date.now();
        const result = await new Promise<{ text: string; ms: number }>((resolve) => {
          const socket = net.connect(short.port, "127.0.0.1");
          let text = "";
          socket.on("data", (c: Buffer) => (text += c.toString("latin1")));
          socket.on("error", () => {});
          socket.write(`POST /drip HTTP/1.1\r\nHost: 127.0.0.1:${short.port}\r\nContent-Length: 1000\r\n\r\n`);
          const drip = setInterval(() => socket.write("x"), 50);
          const giveUp = setTimeout(() => socket.destroy(), 5000);
          socket.on("close", () => {
            clearInterval(drip);
            clearTimeout(giveUp);
            resolve({ text, ms: Date.now() - started });
          });
        });
        expect(status(result.text), result.text).toBe(408);
        expect(result.ms).toBeGreaterThanOrEqual(350);
        expect(result.ms).toBeLessThan(2000);
        await expect.poll(() => cutOff).toContain("POST /drip");
        // The proxy goes on serving.
        const next = await raw(short.port, `POST /whole HTTP/1.1\r\nHost: 127.0.0.1:${short.port}\r\nContent-Length: 3\r\nConnection: close\r\n\r\nabc`);
        expect(status(next)).toBe(200);
        expect(next).toContain("ok body=abc");
      } finally {
        await short.close();
      }
    });

    it("only the request counts: a response streamed for longer, and a keep-alive connection idle for longer, are not cut off", async () => {
      const short = await startProxy({ target: `http://127.0.0.1:${upstreamPort}`, root: process.cwd(), requestTimeoutMs: 300 });
      try {
        const h = `Host: 127.0.0.1:${short.port}`;
        // `/slow` streams forever: still streaming well past the timeout.
        const { text, closed } = await rawUntilClose(short.port, `GET /slow HTTP/1.1\r\n${h}\r\n\r\n`, 1000);
        expect(status(text)).toBe(200);
        expect(closed).toBe(false);
        expect(text.length).toBeGreaterThan(64 * 1024);
        // One keep-alive connection: a request, a pause longer than the timeout, another request.
        const answers = await new Promise<string>((resolve) => {
          const socket = net.connect(short.port, "127.0.0.1");
          let all = "";
          socket.on("data", (c: Buffer) => (all += c.toString("latin1")));
          socket.on("error", () => {});
          socket.on("close", () => resolve(all));
          socket.write(`GET /k1 HTTP/1.1\r\n${h}\r\n\r\n`);
          setTimeout(() => socket.write(`GET /k2 HTTP/1.1\r\n${h}\r\nConnection: close\r\n\r\n`), 800);
        });
        expect(statuses(answers), answers).toEqual([200, 200]);
      } finally {
        await short.close();
      }
    });
  });

  it("nothing above reached the proxy's last-resort log of the main proxy", () => {
    expect(logged).toEqual([]);
  });
});

describe("requestProblem", () => {
  const req = (url: string, rawHeaders: string[], method = "GET", httpVersion = "1.1") => ({ method, url, rawHeaders, httpVersion });
  it("accepts one Host, whatever name it holds (checkedHost decides what a name may do)", () => {
    for (const h of ["127.0.0.1:1", "evil.example", "localhost:1@evil.example", "", "[::1]:3000"]) expect(requestProblem(req("/", ["Host", h])), h).toBeNull();
  });
  it("refuses no Host, two Host headers, a list or spaced Host, and a target that is not a path", () => {
    expect(requestProblem(req("/", []))).toMatch(/no Host/);
    expect(requestProblem(req("/", ["Host", "a", "host", "a"]))).toMatch(/more than one/);
    expect(requestProblem(req("/", ["Host", "a, b"]))).toMatch(/not one host/);
    expect(requestProblem(req("/", ["Host", "a b"]))).toMatch(/not one host/);
    expect(requestProblem(req("http://a/", ["Host", "a"]))).toMatch(/not a path/);
    expect(requestProblem(req("*", ["Host", "a"]))).toMatch(/not a path/);
    expect(requestProblem(req("*", ["Host", "a"], "OPTIONS"))).toBeNull();
    expect(requestProblem(req("/", ["Host", "a"], "GET", "0.9"))).toMatch(/not HTTP\/1/);
    expect(requestProblem(req("/", ["Host", "a"], "GET", "1.0"))).toBeNull();
  });
  it("errorName never returns an error's message", () => {
    expect(errorName(Object.assign(new TypeError("Cookie: sid=secret"), { code: "ERR_X" }))).toBe("ERR_X");
    expect(errorName(new TypeError("Cookie: sid=secret"))).toBe("TypeError");
    expect(errorName(Object.assign(new Error("x"), { code: "sid=secret value" }))).toBe("Error");
    expect(errorName("sid=secret")).toBe("string");
  });
});
