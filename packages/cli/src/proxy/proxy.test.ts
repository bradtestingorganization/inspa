import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingHttpHeaders, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CLIENT_PATH,
  clientSource,
  EARLY_PATH,
  INJECTED_SELECTOR,
  narrowAcceptEncoding,
  OVERLAY_BUNDLE_FILE,
  OVERLAY_PREFIX,
  SCRIPT_TAG,
  startProxy,
  type ProxyHandle,
} from "./index.js";
import { createHtmlInjector, injectionOffset, MAX_HOLD_BYTES } from "./inject.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Café</title></head><body><h1>Héllo ✓</h1></body></html>`;
const INJECTED = PAGE.replace("<head>", `<head>${SCRIPT_TAG}`);
/** The page with the per-response `nonce="..."` the proxy puts on its tags (#1448) taken out. */
const unnonced = (b: Buffer | string): string => b.toString().replace(/ nonce="[^"]*"/g, "");
const JS = randomBytes(300_000);
const JS_GZ = zlib.gzipSync(Buffer.from("export const x = 1;\n".repeat(500)));

interface Seen {
  method?: string;
  url?: string;
  headers: IncomingHttpHeaders;
  rawHeaders: string[];
  body: Buffer;
}

/** Gates the fake upstream's streamed routes: a test lets the rest of a body out when it has seen the start. */
const gates = new Map<string, () => void>();
const gate = (name: string) => new Promise<void>((resolve) => gates.set(name, resolve));
const open = (name: string) => gates.get(name)?.();

let upstream: Server;
let target: string;
let proxy: ProxyHandle;
let overlayDir: string;
let last: Seen;

function readAll(msg: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    msg.on("data", (c: Buffer) => chunks.push(c));
    msg.on("end", () => resolve(Buffer.concat(chunks)));
    msg.on("error", reject);
    msg.on("aborted", () => reject(new Error("aborted")));
  });
}

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

/** A plain HTTP client: no redirects followed, no decompression, so the proxy's bytes are seen as sent. */
function call(base: string, pathname: string, init: { method?: string; headers?: Record<string, string>; body?: Buffer | string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(base + pathname, { method: init.method ?? "GET", headers: init.headers, agent: false }, (res) => {
      readAll(res).then((body) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }), reject);
    });
    req.on("error", reject);
    req.end(init.body);
  });
}

beforeAll(async () => {
  upstream = http.createServer(async (req, res) => {
    const body = await readAll(req);
    last = { method: req.method, url: req.url, headers: req.headers, rawHeaders: req.rawHeaders, body };
    const url = (req.url ?? "/").split("?")[0];
    const html = { "Content-Type": "text/html; charset=utf-8" };
    switch (url) {
      case "/html":
        res.writeHead(200, { ...html, "Content-Length": Buffer.byteLength(PAGE), "Set-Cookie": ["a=1", "b=2"], ETag: '"abc"' });
        res.end(PAGE);
        return;
      case "/stream": {
        // An App Router style page: the shell first, the rest when the data is ready.
        res.writeHead(200, html);
        res.write(`<!DOCTYPE html><html><head><meta charset="utf-8">`);
        await gate("stream");
        res.write(`<title>Streamed</title></head><body><p>shell</p>`);
        res.end(`<p>late</p></body></html>`);
        return;
      }
      case "/gzip": {
        const gz = zlib.gzipSync(PAGE);
        res.writeHead(200, { ...html, "Content-Encoding": "gzip", "Content-Length": gz.length, Vary: "Accept-Encoding" });
        res.end(gz);
        return;
      }
      case "/gzip-stream": {
        const gz = zlib.createGzip();
        res.writeHead(200, { ...html, "Content-Encoding": "gzip" });
        gz.pipe(res);
        gz.write(`<!doctype html><html><head><title>gz</title>`);
        gz.flush();
        await gate("gzip-stream");
        gz.end(`</head><body>late</body></html>`);
        return;
      }
      case "/br": {
        const br = zlib.brotliCompressSync(PAGE);
        res.writeHead(200, { ...html, "Content-Encoding": "br", "Content-Length": br.length });
        res.end(br);
        return;
      }
      case "/odd-encoding":
        res.writeHead(200, { ...html, "Content-Encoding": "zstd" });
        res.end(PAGE);
        return;
      case "/vite":
        res.writeHead(200, html);
        res.end(`<!doctype html><html><head><script type="module" src="/@inspa/client"></script></head><body></body></html>`);
        return;
      case "/no-head":
        res.writeHead(200, html);
        res.end(`<!doctype html><html><body><p>hi</p></body></html>`);
        return;
      case "/app.js":
        res.writeHead(200, { "Content-Type": "text/javascript", "Content-Length": JS.length, ETag: '"js1"' });
        res.end(JS);
        return;
      case "/app.gz.js":
        res.writeHead(200, { "Content-Type": "text/javascript", "Content-Encoding": "gzip", "Content-Length": JS_GZ.length });
        res.end(JS_GZ);
        return;
      case "/chunked.bin":
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        for (let i = 0; i < JS.length; i += 50_000) res.write(JS.subarray(i, i + 50_000));
        res.end();
        return;
      case "/missing":
        res.writeHead(404, "Nope", { "Content-Type": "text/plain" });
        res.end("no such page\n");
        return;
      case "/missing-page":
        res.writeHead(404, html);
        res.end(`<html><head></head><body>404</body></html>`);
        return;
      case "/redirect":
        res.writeHead(302, { Location: "/html?from=redirect" });
        res.end();
        return;
      case "/redirect-abs":
        res.writeHead(307, { Location: `${target}/html?x=1` });
        res.end();
        return;
      case "/redirect-out":
        res.writeHead(301, { Location: "https://example.com/elsewhere" });
        res.end();
        return;
      case "/not-modified":
        res.writeHead(304, { ...html, ETag: '"abc"' });
        res.end();
        return;
      case "/die":
        req.socket.destroy();
        return;
      case "/die-midway":
        res.writeHead(200, { "Content-Type": "text/javascript", "Content-Length": 1000 });
        res.write("partial");
        setTimeout(() => req.socket.destroy(), 20);
        return;
      case "/echo":
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ method: req.method, url: req.url, body: sha(body), bytes: body.length }));
        return;
      default:
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("upstream default\n");
    }
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  target = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;

  overlayDir = mkdtempSync(path.join(tmpdir(), "inspa-proxy-overlay-"));
  mkdirSync(path.join(overlayDir, "features"));
  writeFileSync(path.join(overlayDir, "client.js"), `import "./features/a.js";\nexport function installOverlay() {}\n`);
  writeFileSync(path.join(overlayDir, "client.bundle.js"), `export function installOverlay() {} // bundled\n`);
  writeFileSync(path.join(overlayDir, "features", "a.js"), `export const a = 1;\n`);
  writeFileSync(path.join(overlayDir, "client.d.ts"), `export {};\n`);
  writeFileSync(path.join(overlayDir, "..", "inspa-proxy-secret.js"), `secret\n`);

  proxy = await startProxy({ target, root: "/work/my-app", overlayDir });
});

afterAll(async () => {
  for (const release of gates.values()) release();
  await proxy.close();
  upstream.closeAllConnections();
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
  rmSync(overlayDir, { recursive: true, force: true });
  rmSync(path.join(overlayDir, "..", "inspa-proxy-secret.js"), { force: true });
});

describe("Next's own dev files", () => {
  it("are asked for without the page's Origin, which Next would refuse; anything else keeps it", async () => {
    const own = { Host: `127.0.0.1:${proxy.port}`, Origin: `http://127.0.0.1:${proxy.port}` };
    for (const url of ["/__nextjs_font/geist-latin.woff2", "/docs/_next/static/a.js"]) {
      await call(proxy.url, url, { headers: own });
      expect(last.headers.origin).toBeUndefined();
    }
    await call(proxy.url, "/_next/a.js", { headers: { ...own, Origin: "http://evil.example" } });
    expect(last.headers.origin).toBe("http://evil.example");
    await call(proxy.url, "/save?from=/_next/", { headers: own, method: "POST" });
    expect(last.headers.origin).toBe(own.Origin);
  });
});

describe("a page the app can't show", () => {
  const frame = { "Sec-Fetch-Dest": "iframe", Accept: "text/html" };
  /** An app that gives each answer in turn, then the last one again. */
  const appOf = async (answers: ((res: http.ServerResponse) => void)[], root = "/r") => {
    let asked = 0;
    const app = http.createServer((_req, res) => answers[Math.min(asked++, answers.length - 1)]!(res));
    await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
    const p = await startProxy({ target: `http://127.0.0.1:${(app.address() as AddressInfo).port}`, root, overlayDir });
    return {
      url: p.url,
      asked: () => asked,
      [Symbol.asyncDispose]: async () => {
        await p.close();
        app.close();
      },
    };
  };
  const say = (status: number) => (res: http.ServerResponse) => res.writeHead(status, { "Content-Type": "text/html" }).end(PAGE);

  it("is asked for again while the app is still starting, and not once it has shown a page", async () => {
    await using app = await appOf([say(404), say(200), say(404)]);
    expect((await call(app.url, "/blog", { headers: frame })).status).toBe(200);
    expect(app.asked()).toBe(2);
    expect((await call(app.url, "/nowhere", { headers: frame })).status).toBe(404);
    expect(app.asked()).toBe(3);
  });

  it("says the server broke, in a page the canvas can show, when all it answers is a bare line", async () => {
    await using app = await appOf([say(200), (res) => res.writeHead(500, { "X-Frame-Options": "DENY" }).end("Internal Server Error")]);
    await call(app.url, "/", { headers: frame });
    const broke = await call(app.url, "/", { headers: frame });
    expect(broke.status).toBe(500);
    expect(broke.headers["x-frame-options"]).toBeUndefined();
    expect(broke.body.toString()).toContain("/__inspa/");
    expect(broke.body.toString()).toContain("Your app's server answered with an error (500)");
    // It looks for the server by itself, so the crash does not stay once that is back.
    expect(broke.body.toString()).toContain("location.reload()");
    // Asked as a page: a server may answer anything else while its pages are still broken.
    expect(broke.body.toString()).toContain('accept: "text/html"');
  });

  it("is still answered when the project's folder can't be written to", async () => {
    // Its folder's place is taken by a file, so none can be made, whoever runs this.
    const root = path.join(overlayDir, "read-only");
    mkdirSync(root);
    writeFileSync(path.join(root, ".inspa"), "");
    await using app = await appOf([say(200), say(500)], root);
    await call(app.url, "/", { headers: frame });
    expect((await call(app.url, "/", { headers: frame })).status).toBe(500);
  });
});

describe("startProxy", () => {
  it("listens on 127.0.0.1, on a port of its own", () => {
    const address = proxy.server.address() as AddressInfo;
    expect(address.address).toBe("127.0.0.1");
    expect(proxy.port).toBe(address.port);
    expect(proxy.url).toBe(`http://127.0.0.1:${address.port}`);
    expect(proxy.url).not.toBe(target);
    expect(proxy.target).toBe(target);
  });

  it("listens on the port it is given", async () => {
    const probe = http.createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const p = await startProxy({ target: `${target}/ignored/path`, root: "/r", port, overlayDir });
    try {
      expect(p.port).toBe(port);
      expect(p.target).toBe(target);
      expect((await call(p.url, "/anything")).body.toString()).toBe("upstream default\n");
      // The port is taken now: a second proxy on it is refused.
      await expect(startProxy({ target, root: "/r", port, overlayDir })).rejects.toThrow(/EADDRINUSE/);
    } finally {
      await p.close();
    }
  });

  it("refuses a target that is not an http: or https: URL", async () => {
    await expect(startProxy({ target: "ftp://localhost:3000", root: "/r" })).rejects.toThrow(/only http: and https:/);
    await expect(startProxy({ target: "localhost", root: "/r" })).rejects.toThrow(/not a URL/);
  });

  it("forwards the method, path, query, headers and body", async () => {
    const body = randomBytes(200_000);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const r = await call(proxy.url, "/echo?a=1&b=%20two", {
        method,
        // Content-Length is explicit: Node's client sends a DELETE body unframed otherwise.
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(body.length),
          "X-Custom-Thing": "yes",
          Cookie: "sid=1",
          Authorization: "Bearer t",
        },
        body,
      });
      expect(r.status).toBe(200);
      expect(JSON.parse(r.body.toString())).toEqual({ method, url: "/echo?a=1&b=%20two", body: sha(body), bytes: body.length });
      expect(last.headers["x-custom-thing"]).toBe("yes");
      expect(last.headers.cookie).toBe("sid=1");
      expect(last.headers.authorization).toBe("Bearer t");
      expect(last.headers["content-type"]).toBe("application/octet-stream");
      // The sender's casing survives, and Host is the one the browser used (the proxy's).
      expect(last.rawHeaders).toContain("X-Custom-Thing");
      expect(last.headers.host).toBe(`127.0.0.1:${proxy.port}`);
    }
    await call(proxy.url, "/echo", { method: "OPTIONS" });
    expect(last.method).toBe("OPTIONS");
  });

  it("forwards a streamed (chunked) request body", async () => {
    for (const method of ["POST", "DELETE"]) {
      const parts = [randomBytes(70_000), randomBytes(70_000), randomBytes(10)];
      const reply = await new Promise<Reply>((resolve, reject) => {
        const req = http.request(`${proxy.url}/echo`, { method, agent: false, headers: { "Transfer-Encoding": "chunked" } }, (res) => {
          readAll(res).then((body) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }), reject);
        });
        req.on("error", reject);
        req.write(parts[0]);
        setTimeout(() => {
          req.write(parts[1]);
          req.end(parts[2]);
        }, 20);
      });
      expect(last.headers["transfer-encoding"]).toBe("chunked");
      expect(JSON.parse(reply.body.toString())).toMatchObject({ method, body: sha(Buffer.concat(parts)), bytes: 140_010 });
    }
  });

  it("injects the script as the first child of <head>, and fixes Content-Length", async () => {
    const r = await call(proxy.url, "/html");
    expect(r.status).toBe(200);
    expect(unnonced(r.body)).toBe(INJECTED);
    expect(r.headers["content-length"]).toBeUndefined();
    expect(r.headers["transfer-encoding"]).toBe("chunked");
    expect(r.headers["content-type"]).toBe("text/html; charset=utf-8");
    // Other headers pass, repeated ones included.
    expect(r.headers["set-cookie"]).toEqual(["a=1", "b=2"]);
    expect(r.headers.etag).toBe('"abc"');
  });

  it("injects into a streamed page on its first chunk, before the rest exists", async () => {
    const seen: string[] = [];
    const whole = await new Promise<string>((resolve, reject) => {
      http
        .get(`${proxy.url}/stream`, { agent: false }, (res) => {
          res.on("data", (c: Buffer) => {
            seen.push(c.toString());
            // The upstream is still waiting at its gate: this chunk is all it has sent.
            if (seen.length === 1) open("stream");
          });
          res.on("end", () => resolve(seen.join("")));
          res.on("error", reject);
        })
        .on("error", reject);
    });
    expect(unnonced(seen[0]!)).toBe(`<!DOCTYPE html><html><head>${SCRIPT_TAG}<meta charset="utf-8">`);
    expect(seen.length).toBeGreaterThan(1);
    expect(unnonced(whole)).toBe(
      `<!DOCTYPE html><html><head>${SCRIPT_TAG}<meta charset="utf-8"><title>Streamed</title></head><body><p>shell</p><p>late</p></body></html>`,
    );
  });

  it("injects into gzip and brotli HTML, and sends it uncompressed", async () => {
    for (const p of ["/gzip", "/br"]) {
      const r = await call(proxy.url, p, { headers: { "Accept-Encoding": "gzip, deflate, br, zstd" } });
      expect(unnonced(r.body)).toBe(INJECTED);
      expect(r.headers["content-encoding"]).toBeUndefined();
      expect(r.headers["content-length"]).toBeUndefined();
    }
    // The dev server is only offered the codings the proxy can read.
    expect(last.headers["accept-encoding"]).toBe("gzip, deflate, br");
    expect((await call(proxy.url, "/gzip")).headers.vary).toBe("Accept-Encoding");
  });

  it("injects into streamed gzip HTML on the first chunk", async () => {
    const seen: string[] = [];
    await new Promise<void>((resolve, reject) => {
      http
        .get(`${proxy.url}/gzip-stream`, { agent: false }, (res) => {
          res.on("data", (c: Buffer) => {
            seen.push(c.toString());
            if (seen.length === 1) open("gzip-stream");
          });
          res.on("end", () => resolve());
          res.on("error", reject);
        })
        .on("error", reject);
    });
    expect(unnonced(seen[0]!)).toBe(`<!doctype html><html><head>${SCRIPT_TAG}<title>gz</title>`);
    expect(unnonced(seen.join(""))).toBe(`<!doctype html><html><head>${SCRIPT_TAG}<title>gz</title></head><body>late</body></html>`);
  });

  it("passes HTML in a coding it cannot read through unchanged", async () => {
    const r = await call(proxy.url, "/odd-encoding");
    expect(r.headers["content-encoding"]).toBe("zstd");
    expect(r.body.toString()).toBe(PAGE);
  });

  it("does not inject twice into a page that loads /@inspa/client", async () => {
    const r = await call(proxy.url, "/vite");
    expect(r.body.toString()).not.toContain(CLIENT_PATH);
    expect(r.body.toString().match(/<script/g)).toHaveLength(1);
  });

  it("injects after <html> when the page has no <head>", async () => {
    const r = await call(proxy.url, "/no-head");
    expect(unnonced(r.body)).toBe(`<!doctype html><html>${SCRIPT_TAG}<body><p>hi</p></body></html>`);
  });

  it("leaves HTML that a script fetched alone, and injects into a framed page", async () => {
    const fetched = await call(proxy.url, "/html", { headers: { "Sec-Fetch-Dest": "empty" } });
    expect(fetched.body.toString()).toBe(PAGE);
    expect(fetched.headers["content-length"]).toBe(String(Buffer.byteLength(PAGE)));
    const framed = await call(proxy.url, "/html", { headers: { "Sec-Fetch-Dest": "iframe" } });
    expect(unnonced(framed.body)).toBe(INJECTED);
  });

  it("passes every other response through byte for byte", async () => {
    const js = await call(proxy.url, "/app.js");
    expect(js.status).toBe(200);
    expect(sha(js.body)).toBe(sha(JS));
    expect(js.headers["content-length"]).toBe(String(JS.length));
    expect(js.headers["content-type"]).toBe("text/javascript");
    expect(js.headers.etag).toBe('"js1"');

    // Compressed non-HTML is not touched: same bytes, same headers.
    const gz = await call(proxy.url, "/app.gz.js", { headers: { "Accept-Encoding": "gzip" } });
    expect(sha(gz.body)).toBe(sha(JS_GZ));
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(gz.headers["content-length"]).toBe(String(JS_GZ.length));

    const chunked = await call(proxy.url, "/chunked.bin");
    expect(sha(chunked.body)).toBe(sha(JS));
  });

  it("passes a 404 through, and injects into an HTML 404 page", async () => {
    const plain = await call(proxy.url, "/missing");
    expect(plain.status).toBe(404);
    expect(plain.body.toString()).toBe("no such page\n");
    const page = await call(proxy.url, "/missing-page");
    expect(page.status).toBe(404);
    expect(unnonced(page.body)).toBe(`<html><head>${SCRIPT_TAG}</head><body>404</body></html>`);
  });

  it("passes redirects through, and keeps one to the dev server's own origin on the proxy", async () => {
    const rel = await call(proxy.url, "/redirect");
    expect(rel.status).toBe(302);
    expect(rel.headers.location).toBe("/html?from=redirect");
    const abs = await call(proxy.url, "/redirect-abs");
    expect(abs.status).toBe(307);
    expect(abs.headers.location).toBe(`${proxy.url}/html?x=1`);
    const out = await call(proxy.url, "/redirect-out");
    expect(out.status).toBe(301);
    expect(out.headers.location).toBe("https://example.com/elsewhere");
  });

  it("leaves responses without a body alone (HEAD, 304)", async () => {
    const head = await call(proxy.url, "/html", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.body.length).toBe(0);
    expect(head.headers["content-length"]).toBe(String(Buffer.byteLength(PAGE)));
    const notModified = await call(proxy.url, "/not-modified", { headers: { "If-None-Match": '"abc"' } });
    expect(notModified.status).toBe(304);
    expect(notModified.body.length).toBe(0);
    expect(last.headers["if-none-match"]).toBe('"abc"');
  });

  it("answers 502 with a plain message when the dev server dies or is not there", async () => {
    const died = await call(proxy.url, "/die");
    expect(died.status).toBe(502);
    expect(died.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(died.body.toString()).toContain(`Inspa proxy: could not reach the dev server at ${target}`);

    // Nothing listens on the proxy's own old port once it is closed.
    const gone = await startProxy({ target, root: "/r", overlayDir });
    const dead = await startProxy({ target: gone.url, root: "/r", overlayDir });
    await gone.close();
    try {
      const r = await call(dead.url, "/html");
      expect(r.status).toBe(502);
      expect(r.body.toString()).toMatch(/could not reach the dev server at http:\/\/127\.0\.0\.1:\d+ \(ECONNREFUSED\)/);
    } finally {
      await dead.close();
    }
    // The proxy itself is still up.
    expect((await call(proxy.url, "/app.js")).status).toBe(200);
  });

  it("drops the connection when the dev server dies mid-response", async () => {
    await expect(call(proxy.url, "/die-midway")).rejects.toThrow();
    expect((await call(proxy.url, "/html")).status).toBe(200);
  });

  it("serves the client module", async () => {
    const r = await call(proxy.url, CLIENT_PATH);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    const src = r.body.toString();
    expect(src).toBe(clientSource("/work/my-app"));
    expect(src).toContain(
      `const meta = {"version":1,"root":"/work/my-app","runtimeSource":true,"sourceRev":"/__inspa/rev","buildRootPath":"/__inspa/build-root"};`,
    );
    expect(src).toContain("window.__INSPA__ = meta;");
    expect(src).toContain(`await import("${OVERLAY_PREFIX}client.js")`);
    expect(src).toContain("installOverlay();");
    expect(clientSource("C:\\work\\app")).toContain(`"root":"C:/work/app"`);
  });

  it("the client module sets window.__INSPA__ and installs the overlay, once", async () => {
    // Run the served module body with a stand-in window, document and import().
    const src = (await call(proxy.url, CLIENT_PATH)).body.toString();
    const run = async (viteClientOnPage: boolean) => {
      const win: { __INSPA__?: unknown } = {};
      const imported: string[] = [];
      let installs = 0;
      const doc = {
        querySelector: (sel: string) => (expect(sel).toBe('script[src^="/@inspa/client"]'), viteClientOnPage ? {} : null),
        querySelectorAll: () => [],
      };
      const load = async (spec: string) => (imported.push(spec), { installOverlay: () => void installs++, keepLayerOutUntilHydrated: async () => {} });
      const body = src.replaceAll("await import(", "await __import(").replace("export default meta;", "return meta;");
      const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => (...a: unknown[]) => Promise<unknown>;
      await new AsyncFunction("window", "document", "__import", body)(win, doc, load);
      return { win, imported, installs };
    };
    const fresh = await run(false);
    expect(fresh.win.__INSPA__).toEqual({
      version: 1,
      root: "/work/my-app",
      runtimeSource: true,
      sourceRev: "/__inspa/rev",
      buildRootPath: "/__inspa/build-root",
    });
    expect(fresh.imported).toEqual(["/__inspa/overlay/client.js", "/__inspa/overlay/hydration.js"]);
    expect(fresh.installs).toBe(1);
    const withVite = await run(true);
    expect(withVite.win.__INSPA__).toBeUndefined();
    expect(withVite.installs).toBe(0);
  });

  it("the client module moves the proxy's own tags to the end of <head> before the app hydrates (#1630)", async () => {
    // React 18 hydrating `document` compares <head>'s children in order: an injected script in front of
    // the app's <meta charSet> made it throw the server HTML away, while extra nodes at the end are left
    // alone. The move is the module's first, synchronous step, before it awaits anything and before the
    // app's modules run; the tags stay in the page (with their nonce, #1627) and never run twice.
    const src = (await call(proxy.url, CLIENT_PATH)).body.toString();
    const early = { tag: `<script src="${EARLY_PATH}" nonce="x">` };
    const client = { tag: `<script type="module" src="${CLIENT_PATH}" nonce="x">` };
    const head: { tag: string }[] = [early, client, { tag: `<meta charSet="utf-8">` }, { tag: `<title>` }];
    const order: string[] = [];
    const doc = {
      querySelector: () => null,
      querySelectorAll: (sel: string) => (expect(sel).toBe(INJECTED_SELECTOR), [early, client]),
      head: { appendChild: (node: { tag: string }) => (head.splice(head.indexOf(node), 1), head.push(node), order.push("moved"), node) },
    };
    const load = async (spec: string) => (
      order.push(`imported ${spec.split("/").pop()}`),
      { installOverlay: () => void order.push("installed"), keepLayerOutUntilHydrated: async () => void order.push("layer waits for hydration") }
    );
    const body = src.replaceAll("await import(", "await __import(").replace("export default meta;", "return meta;");
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => (...a: unknown[]) => Promise<unknown>;
    const done = new AsyncFunction("window", "document", "__import", body)({}, doc, load);
    expect(head.map((n) => n.tag)).toEqual([`<meta charSet="utf-8">`, `<title>`, early.tag, client.tag]); // synchronously
    await done;
    // The overlay is installed at once; only its layer waits for React to hydrate the document.
    expect(order).toEqual(["moved", "moved", "imported client.js", "imported hydration.js", "installed", "layer waits for hydration"]);
    expect(INJECTED_SELECTOR).toContain(`script[src^="${CLIENT_PATH}"]`);
    expect(INJECTED_SELECTOR).toContain(`script[src^="${EARLY_PATH}"]`);
  });

  it("serves the overlay modules, and nothing outside their folder", async () => {
    const client = await call(proxy.url, `${OVERLAY_PREFIX}client.js`);
    expect(client.status).toBe(200);
    expect(client.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    // #51: `client.js` is answered by the bundle, never by the raw module (its imports would not resolve in a browser).
    expect(client.body.toString()).toBe("export function installOverlay() {} // bundled\n");
    expect((await call(proxy.url, `${OVERLAY_PREFIX}features/a.js?v=1`)).body.toString()).toBe("export const a = 1;\n");
    expect((await call(proxy.url, `${OVERLAY_PREFIX}client.js`, { method: "HEAD" })).headers["content-length"]).toBe(String(client.body.length));

    for (const bad of [
      `${OVERLAY_PREFIX}nope.js`,
      `${OVERLAY_PREFIX}client.d.ts`,
      `${OVERLAY_PREFIX}features`,
      `${OVERLAY_PREFIX}%2e%2e/inspa-proxy-secret.js`,
      `${OVERLAY_PREFIX}..%2finspa-proxy-secret.js`,
      "/__inspa/other",
    ]) {
      const r = await call(proxy.url, bad);
      expect([bad, r.status]).toEqual([bad, 404]);
      expect(r.body.toString()).toBe("Inspa proxy: not found.\n");
    }
    expect((await call(proxy.url, CLIENT_PATH, { method: "POST" })).status).toBe(405);
    expect((await call(proxy.url, `${OVERLAY_PREFIX}%E0%A4%A.js`)).status).toBe(400);
  });

  it("close() ends open connections", async () => {
    const p = await startProxy({ target, root: "/r", overlayDir });
    const agent = new http.Agent({ keepAlive: true });
    await new Promise<void>((resolve, reject) => {
      http.get(`${p.url}/app.js`, { agent }, (res) => res.resume().on("end", () => resolve())).on("error", reject);
    });
    await p.close(); // would hang on the kept-alive socket otherwise
    agent.destroy();
    await expect(call(p.url, "/app.js")).rejects.toThrow(/ECONNREFUSED/);
  });
});

describe("narrowAcceptEncoding", () => {
  it("keeps only the codings the proxy can decode", () => {
    expect(narrowAcceptEncoding("gzip, deflate, br, zstd")).toBe("gzip, deflate, br");
    expect(narrowAcceptEncoding("zstd;q=1.0, gzip;q=0.5, identity")).toBe("gzip;q=0.5, identity");
    expect(narrowAcceptEncoding("zstd, *")).toBeUndefined();
  });
});

describe("createHtmlInjector", () => {
  const run = (chunks: (string | Buffer)[]): Promise<Buffer[]> =>
    new Promise((resolve, reject) => {
      const out: Buffer[] = [];
      const t = createHtmlInjector();
      t.on("data", (c: Buffer) => out.push(c));
      t.on("end", () => resolve(out));
      t.on("error", reject);
      for (const c of chunks) t.write(c);
      t.end();
    });
  const text = async (chunks: (string | Buffer)[]) => Buffer.concat(await run(chunks)).toString();

  it("finds a <head> tag split across chunks, with attributes and any casing", async () => {
    expect(await text(["<html><he", "ad>", "<title>x</title>"])).toBe(`<html><head>${SCRIPT_TAG}<title>x</title>`);
    expect(await text([`<HEAD data-x="1"`, ` class="a">rest`])).toBe(`<HEAD data-x="1" class="a">${SCRIPT_TAG}rest`);
    expect(await text(["<html>\n<head\n>", "x"])).toBe(`<html>\n<head\n>${SCRIPT_TAG}x`);
  });

  it("does not take <header> for <head>", async () => {
    expect(await text(["<html><body><header>x</header></body></html>"])).toBe(`<html>${SCRIPT_TAG}<body><header>x</header></body></html>`);
  });

  it("falls back to after the doctype, or the start, and leaves an empty body empty", async () => {
    expect(await text(["<!DOCTYPE html>\n<p>hi</p>"])).toBe(`<!DOCTYPE html>${SCRIPT_TAG}\n<p>hi</p>`);
    expect(await text(["<p>hi</p>"])).toBe(`${SCRIPT_TAG}<p>hi</p>`);
    expect(await run([])).toEqual([]);
  });

  it("passes later chunks through as they are, one for one", async () => {
    const out = await run(["<head>", "a", "b", "c"]);
    expect(out.map(String)).toEqual([`<head>${SCRIPT_TAG}`, "a", "b", "c"]);
  });

  it("keeps multi-byte characters split across chunks intact", async () => {
    const bytes = Buffer.from('<html lang="日本語"><head><title>✓ é 日本</title></head>');
    const cut = bytes.indexOf(Buffer.from("本語")) + 1; // inside a 3-byte character, before <head>
    const out = await text([bytes.subarray(0, cut), bytes.subarray(cut)]);
    expect(out).toBe(`<html lang="日本語"><head>${SCRIPT_TAG}<title>✓ é 日本</title></head>`);
  });

  it("stops holding bytes after MAX_HOLD_BYTES without a <head>", async () => {
    const filler = "x".repeat(MAX_HOLD_BYTES);
    const out = await run([filler, "<head>later</head>"]);
    expect(out[0]!.toString()).toBe(SCRIPT_TAG + filler);
    expect(out[1]!.toString()).toBe("<head>later</head>");
  });

  it("skips a page that already loads an Inspa client", async () => {
    const vite = `<head><script type="module" src="/@inspa/client"></script></head>`;
    expect(await text([vite])).toBe(vite);
    const own = `<head>${SCRIPT_TAG}</head>`;
    expect(await text([own])).toBe(own);
  });

  it("injectionOffset waits for a complete <head> tag", () => {
    expect(injectionOffset("<!doctype html><html><head", false)).toBeNull();
    expect(injectionOffset("<!doctype html><html><head", true)).toBe("<!doctype html><html>".length);
    expect(injectionOffset("<html><head>", false)).toBe(12);
    expect(injectionOffset("<html><body>", false)).toBe(6);
  });
});

describe("an overlay build without its bundle", () => {
  it("answers client.js with a 500 that names the missing bundle, not the raw module", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "inspa-proxy-nobundle-"));
    writeFileSync(path.join(dir, "client.js"), `import "@inspa/protocol/overlay/constants";\nexport function installOverlay() {}\n`);
    const p = await startProxy({ target, root: "/r", overlayDir: dir });
    try {
      const r = await call(p.url, `${OVERLAY_PREFIX}client.js`);
      expect(r.status).toBe(500);
      expect(r.body.toString()).toContain(OVERLAY_BUNDLE_FILE);
      expect(r.body.toString()).not.toContain("installOverlay");
    } finally {
      await p.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the overlay build copy", () => {
  const script = path.resolve(here, "..", "..", "scripts", "copy-overlay.mjs");

  it("copy-overlay.mjs copies the .js modules only, replacing an older copy", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "inspa-copy-overlay-"));
    try {
      const from = path.join(dir, "from");
      const to = path.join(dir, "to");
      mkdirSync(path.join(from, "features"), { recursive: true });
      writeFileSync(path.join(from, "client.js"), "export {};\n");
      writeFileSync(path.join(from, "client.bundle.js"), "export {};\n");
      writeFileSync(path.join(from, "client.d.ts"), "export {};\n");
      writeFileSync(path.join(from, "client.js.map"), "{}\n");
      writeFileSync(path.join(from, "features", "a.js"), "export {};\n");
      mkdirSync(to);
      writeFileSync(path.join(to, "stale.js"), "old\n");

      const ok = spawnSync(process.execPath, [script, from, to], { encoding: "utf8" });
      expect(ok.stderr).toBe("");
      expect(ok.status).toBe(0);
      expect(readdirSync(to).sort()).toEqual(["client.bundle.js", "client.js", "features"]);
      expect(readdirSync(path.join(to, "features"))).toEqual(["a.js"]);

      const missing = spawnSync(process.execPath, [script, path.join(dir, "nowhere"), to], { encoding: "utf8" });
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain("Build @inspa/overlay first");

      // #51: the browser runs only client.bundle.js, so an overlay build without it fails the copy (and the build).
      rmSync(path.join(from, "client.bundle.js"));
      const unbundled = spawnSync(process.execPath, [script, from, to], { encoding: "utf8" });
      expect(unbundled.status).toBe(1);
      expect(unbundled.stderr).toContain(`${path.join(from, "client.bundle.js")} not found`);
      expect(unbundled.stderr).toContain("Build @inspa/overlay first");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the overlay sources import only each other and the zod-free protocol constants, which the bundle inlines", () => {
    const overlaySrc = path.resolve(here, "..", "..", "..", "overlay", "src");
    // #51: the one bare import the overlay may make. It is a module with no imports of its own (a test in
    // @inspa/protocol holds that), so client.bundle.js stays self-contained and carries no zod.
    const allowed = new Set(["@inspa/protocol/overlay/constants"]);
    const bare: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(file);
        else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
          const code = readFileSync(file, "utf8");
          // Type-only imports are erased by tsc; every other specifier must be relative (and end in .js) or allowed.
          for (const m of code.matchAll(
            /^\s*(?:import|export)\s+(?!type\b)[^;]*?\bfrom\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm,
          )) {
            const spec = m[1] ?? m[2] ?? m[3]!;
            if (!/^\.{1,2}\/.*\.js$/.test(spec) && !allowed.has(spec)) bare.push(`${path.relative(overlaySrc, file)}: ${spec}`);
          }
        }
      }
    };
    expect(existsSync(path.join(overlaySrc, "client.ts"))).toBe(true);
    walk(overlaySrc);
    expect(bare).toEqual([]);
  });
});
