/**
 * The proxy's part of React 19 click-to-source (#1422): the early script, and the one module of a
 * Vite dev server the proxy answers itself. The fake dev server below serves what Vite serves.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// The real capture, from the overlay's source: what the built overlay folder holds as `runtime-source/react19/capture.js`.
import { installCapture } from "@inspa/overlay/runtime-source/react19/capture";
import { CLIENT_PATH, EARLY_PATH, EARLY_TAG, SCRIPT_TAG, startProxy, type ProxyHandle } from "../index.js";
import { createHtmlInjector } from "../inject.js";
import { CAPTURE_MODULE, earlySource, loadEarlySource, reloadWhenRebuilt } from "./early.js";
import { RAW_MARKER, viteRuntimeRequest, wrapperModule } from "./vite-runtime.js";

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><script type="module" src="/src/main.tsx"></script></head><body><div id="root"></div></body></html>`;
const RUNTIME = `var require_jsx_dev_runtime = () => ({ jsxDEV() {} });\nexport default require_jsx_dev_runtime();\n//# sourceMappingURL=react_jsx-dev-runtime.js.map\n`;
const RUNTIME_HEADERS = { "Content-Type": "text/javascript", "Cache-Control": "max-age=31536000,immutable", ETag: 'W/"runtime"' };
const DEPS = "/node_modules/.vite/deps";
/** A stand-in for the built capture module: an ES module that exports `installCapture`. */
const FAKE_CAPTURE = `export function installCapture(win) {\n  win.__INSPA_R19__ = { via: null, wrap(runtime, via) { this.via = via; return runtime; }, lookup() {} };\n  return win.__INSPA_R19__;\n}\n`;

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}
function call(base: string, pathname: string, method = "GET"): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(base + pathname, { method, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString() }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

let upstream: Server;
let target: string;
let withCapture: ProxyHandle;
let without: ProxyHandle;
let overlayDir: string;
let plainOverlayDir: string;
/** Every URL the fake dev server was asked for. */
let asked: string[] = [];

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    const url = req.url ?? "/";
    asked.push(url);
    const pathname = url.split("?")[0]!;
    if (pathname === "/" || pathname === "/with-client") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(pathname === "/" ? PAGE : PAGE.replace("<head>", `<head><script type="module" src="${CLIENT_PATH}"></script>`));
    } else if (pathname.endsWith("react_jsx-dev-runtime.js") || pathname.endsWith(".js") || pathname.endsWith(".jsx")) {
      res.writeHead(200, RUNTIME_HEADERS);
      res.end(RUNTIME);
    } else {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not found\n");
    }
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  target = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;

  overlayDir = mkdtempSync(path.join(tmpdir(), "inspa-proxy-r19-"));
  writeFileSync(path.join(overlayDir, "client.js"), `export function installOverlay() {}\n`);
  mkdirSync(path.dirname(path.join(overlayDir, CAPTURE_MODULE)), { recursive: true });
  writeFileSync(path.join(overlayDir, CAPTURE_MODULE), FAKE_CAPTURE);
  plainOverlayDir = mkdtempSync(path.join(tmpdir(), "inspa-proxy-r19-plain-"));
  writeFileSync(path.join(plainOverlayDir, "client.js"), `export function installOverlay() {}\n`);

  withCapture = await startProxy({ target, root: "/work/app", overlayDir });
  without = await startProxy({ target, root: "/work/app", overlayDir: plainOverlayDir });
});

afterAll(async () => {
  await withCapture.close();
  await without.close();
  upstream.closeAllConnections();
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
  rmSync(overlayDir, { recursive: true, force: true });
  rmSync(plainOverlayDir, { recursive: true, force: true });
});

describe("the early script", () => {
  it("is a classic, parser-blocking script tag", () => {
    expect(EARLY_PATH).toBe("/__inspa/early.js");
    expect(EARLY_TAG).toBe(`<script src="/__inspa/early.js"></script>`);
    expect(EARLY_TAG).not.toMatch(/async|defer|type=/);
  });

  it("is injected beside the overlay's module script, first in <head>", async () => {
    const page = await call(withCapture.url, "/");
    expect(page.body.replace(/ nonce="[^"]*"/g, "")).toBe(PAGE.replace("<head>", `<head>${SCRIPT_TAG}${EARLY_TAG}`));
    // Before the app's own module script too.
    // The early script (with the nonce the proxy now puts on its tags) comes before the app's own module.
    const early = page.body.indexOf(`src="${EARLY_PATH}"`);
    expect(early).toBeGreaterThan(-1);
    expect(early).toBeLessThan(page.body.indexOf(`src="/src/main.tsx"`));
    // Behind the overlay's, which the browser holds back anyway: it marks both for React (SETTLE_TAGS).
    expect(early).toBeGreaterThan(page.body.indexOf(`src="${CLIENT_PATH}"`));
  });

  it("is not injected twice: a page that already loads an Inspa client is left as it is", async () => {
    const page = await call(withCapture.url, "/with-client");
    expect(page.body.split(EARLY_PATH)).toHaveLength(1);
    expect(page.body.split(CLIENT_PATH)).toHaveLength(2);
    // And a page that went through one proxy passes a second injector unchanged.
    const once = PAGE.replace("<head>", `<head>${EARLY_TAG}${SCRIPT_TAG}`);
    const out: Buffer[] = [];
    const injector = createHtmlInjector(EARLY_TAG + SCRIPT_TAG);
    injector.on("data", (chunk: Buffer) => out.push(chunk));
    await new Promise<void>((resolve) => injector.end(once, resolve));
    expect(Buffer.concat(out).toString()).toBe(once);
  });

  it("is served by the proxy and never reaches the dev server", async () => {
    asked = [];
    const script = await call(withCapture.url, EARLY_PATH);
    expect(script.status).toBe(200);
    expect(script.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(script.headers["cache-control"]).toBe("no-store");
    // The marks, the capture, then the hot-reload socket rewrite for this proxy's dev server (#1632, ../socket.ts).
    expect(script.body).toMatch(/^for \(const tag of .*setAttribute\("async", ""\);\n/);
    expect(script.body).toContain((await loadEarlySource(overlayDir))!);
    expect(script.body).toContain("win.__INSPA_R19__ =");
    expect(script.body).toContain("rewriteSockets");
    // And the rebuilds' `inspa:hot-update` for the overlay (#950, ../hot-update-tap.ts).
    expect(script.body).toContain("tapHotUpdates");
    expect((await call(withCapture.url, EARLY_PATH, "HEAD")).headers["content-length"]).toBe(String(Buffer.byteLength(script.body)));
    expect((await call(withCapture.url, EARLY_PATH, "POST")).status).toBe(405);
    expect(asked).toEqual([]);

    // It is a classic script: it runs with nothing but `window`, and leaves the capture there.
    const window: { __INSPA_R19__?: { wrap: unknown } } = {};
    vm.runInNewContext(script.body, { window });
    expect(typeof window.__INSPA_R19__?.wrap).toBe("function");
  });

  it("with the real capture function: one self-contained script that installs the capture and the DevTools hook", () => {
    const source = earlySource(installCapture);
    const window: Record<string, { via?: unknown; wrap?: unknown; inject?: unknown } | undefined> = {};
    vm.runInNewContext(source, { window });
    expect(window.__INSPA_R19__).toMatchObject({ via: null });
    expect(typeof window.__INSPA_R19__?.wrap).toBe("function");
    expect(typeof window.__REACT_DEVTOOLS_GLOBAL_HOOK__?.inject).toBe("function");
    // A window it cannot write to: the page's other scripts still run.
    expect(() => vm.runInNewContext(source, { window: null })).not.toThrow();
  });

  it("an overlay build without the capture module: no early script, and the page gets the overlay's tag alone", async () => {
    expect(await loadEarlySource(plainOverlayDir)).toBeNull();
    expect((await call(without.url, "/")).body.replace(/ nonce="[^"]*"/g, "")).toBe(PAGE.replace("<head>", `<head>${SCRIPT_TAG}`));
    const script = await call(without.url, EARLY_PATH);
    expect(script.status).toBe(404);
    expect(script.body).toBe("Inspa proxy: not found.\n");
  });

  it("a capture module that does not load or exports something else: no early script", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "inspa-proxy-r19-bad-"));
    try {
      mkdirSync(path.dirname(path.join(dir, CAPTURE_MODULE)), { recursive: true });
      writeFileSync(path.join(dir, CAPTURE_MODULE), `export const installCapture = 1;\n`);
      expect(await loadEarlySource(dir)).toBeNull();
      // A capture module that imports something is not self-contained: no early script.
      writeFileSync(path.join(dir, "helper.js"), `export const x = 1;\n`);
      writeFileSync(path.join(dir, CAPTURE_MODULE), `import { x } from "../../helper.js";\nexport function installCapture(win) { win.x = x; }\n`);
      expect(await loadEarlySource(dir)).toBeNull();
      writeFileSync(path.join(dir, CAPTURE_MODULE), `export function installCapture( {\n`);
      expect(await loadEarlySource(dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Vite's react/jsx-dev-runtime module", () => {
  const url = `${DEPS}/react_jsx-dev-runtime.js?v=8367a873`;

  it("is answered with a module that imports the real one, wraps it and exports it again", async () => {
    asked = [];
    const answer = await call(withCapture.url, url);
    expect(answer.status).toBe(200);
    expect(answer.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(answer.headers["cache-control"]).toBe("no-store");
    expect(answer.body).toBe(wrapperModule(`${url}&${RAW_MARKER}`));
    expect(answer.body.split("\n")).toEqual([
      `import runtime from "${DEPS}/react_jsx-dev-runtime.js?v=8367a873&inspa-raw";`,
      `globalThis.__INSPA_R19__?.wrap(runtime, "vite");`,
      `export default runtime;`,
      `export * from "${DEPS}/react_jsx-dev-runtime.js?v=8367a873&inspa-raw";`,
      ``,
    ]);
    expect(asked).toEqual([]); // the dev server was not asked
  });

  it("the wrapper's own import reaches the dev server without the marker, and comes back byte for byte", async () => {
    asked = [];
    const raw = await call(withCapture.url, `${url}&${RAW_MARKER}`);
    expect(asked).toEqual([url]);
    expect(raw.status).toBe(200);
    expect(raw.body).toBe(RUNTIME);
    expect(raw.headers["cache-control"]).toBe(RUNTIME_HEADERS["Cache-Control"]);
    expect(raw.headers.etag).toBe(RUNTIME_HEADERS.ETag);
    expect(raw.headers["content-type"]).toBe("text/javascript");
  });

  it("works under a base path, with no query, and with the marker anywhere in the query", () => {
    expect(viteRuntimeRequest(`/app${DEPS}/react_jsx-dev-runtime.js?v=1`)).toEqual({ kind: "wrap", raw: `/app${DEPS}/react_jsx-dev-runtime.js?v=1&inspa-raw` });
    expect(viteRuntimeRequest(`${DEPS}/react_jsx-dev-runtime.js`)).toEqual({ kind: "wrap", raw: `${DEPS}/react_jsx-dev-runtime.js?inspa-raw` });
    expect(viteRuntimeRequest(`${DEPS}/react_jsx-dev-runtime.js?inspa-raw`)).toEqual({ kind: "raw", forward: `${DEPS}/react_jsx-dev-runtime.js` });
    expect(viteRuntimeRequest(`${DEPS}/react_jsx-dev-runtime.js?inspa-raw&v=1`)).toEqual({ kind: "raw", forward: `${DEPS}/react_jsx-dev-runtime.js?v=1` });
    expect(viteRuntimeRequest(`${DEPS}/react_jsx-dev-runtime.js?v=1&inspa-raw&x=2`)).toEqual({
      kind: "raw",
      forward: `${DEPS}/react_jsx-dev-runtime.js?v=1&x=2`,
    });
  });

  it("every other module passes through unchanged", async () => {
    for (const other of [
      `${DEPS}/react_jsx-dev-runtime.js.map`,
      `${DEPS}/react_jsx-runtime.js?v=1`,
      `${DEPS}/react.js?v=1`,
      `${DEPS}/react-dom_client.js?v=1`,
      `/src/deps/react_jsx-dev-runtime.jsx`,
      `/react_jsx-dev-runtime.js`,
      `/src/main.js?file=/deps/react_jsx-dev-runtime.js`,
    ]) {
      expect([other, viteRuntimeRequest(other)]).toEqual([other, null]);
    }
    asked = [];
    const other = await call(withCapture.url, `${DEPS}/react.js?v=1`);
    expect(other.body).toBe(RUNTIME);
    expect(other.headers.etag).toBe(RUNTIME_HEADERS.ETag);
    // Only GET is answered by the proxy.
    const head = await call(withCapture.url, url, "HEAD");
    expect(head.body).toBe("");
    expect(asked).toEqual([`${DEPS}/react.js?v=1`, url]);
  });

  it("without the early script the module is not touched either", async () => {
    asked = [];
    const answer = await call(without.url, url);
    expect(answer.body).toBe(RUNTIME);
    expect(answer.headers.etag).toBe(RUNTIME_HEADERS.ETag);
    expect(asked).toEqual([url]);
  });

  it("the wrapper only re-exports when the page has no capture", () => {
    // The three lines as a function body: import and export replaced by a local and a return.
    const body = wrapperModule("/x.js?inspa-raw")
      .replace(/^import runtime from .*$/m, "")
      .replace(/^export default runtime;$/m, "")
      .replace(/^export \* from .*$/m, "return runtime;");
    const run = (page: object, runtime: object) => new Function("globalThis", "runtime", body)(page, runtime) as unknown;
    const runtime = { jsxDEV() {} };
    expect(run({}, runtime)).toBe(runtime);
    const seen: unknown[] = [];
    expect(run({ __INSPA_R19__: { wrap: (...args: unknown[]) => void seen.push(args) } }, runtime)).toBe(runtime);
    expect(seen).toEqual([[runtime, "vite"]]);
  });
});

it("a page whose script was rebuilt away loads again; one whose script is just missing, or loaded by code, doesn't", async () => {
  const fails = async (script: { async?: boolean; src: string }, now: string) => {
    let on: (e: { target: unknown }) => void = () => undefined;
    let reloads = 0;
    reloadWhenRebuilt({
      parent: null,
      location: { href: "http://a/invoices", origin: "http://a", reload: () => void reloads++ },
      addEventListener: (_type, listener) => void (on = listener),
      fetch: async () => ({ ok: true, text: async () => now }),
    });
    on({ target: { tagName: "SCRIPT", async: script.async ?? false, getAttribute: () => script.src } });
    await new Promise((r) => setTimeout(r));
    return reloads;
  };
  expect(await fails({ src: "main.1.js" }, '<script src="main.2.js">')).toBe(1);
  expect(await fails({ src: "main.1.js" }, '<script src="main.1.js">')).toBe(0);
  expect(await fails({ src: "chunk.1.js", async: true }, "")).toBe(0);
  expect(await fails({ src: "https://cdn/x.js" }, "")).toBe(0);
});
