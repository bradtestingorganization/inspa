/**
 * The overlay's script in server-rendered pages (#1631): React Router 7 and Remix render the
 * document on the Vite dev server and have no index.html, so `transformIndexHtml` never runs.
 * The tag is appended after the page's last byte; nothing in the page is located or changed.
 * What the browser's parser makes of the result: ./ssr-html-parse.test.ts.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Plugin, type ViteDevServer } from "vite";
import inspa, { CLIENT_URL } from "../src/index.js";

import { bigHead, HEAD, PAGES, REST, TAG } from "./ssr-html-pages.js";

/** A stand-in for a framework's request handler: it renders the page on the dev server, as RR7 and Remix do. */
function ssrFramework(): Plugin {
  return {
    name: "fake-ssr",
    configureServer(server) {
      return () => {
        server.middlewares.use((req, res, next) => {
          const u = new URL(req.url ?? "/", "http://x");
          if (u.pathname === "/page") {
            // A page streamed in chunks of `size` bytes, React Router style: writeHead with a headers object.
            const page = Buffer.from(u.searchParams.has("kb") ? bigHead(Number(u.searchParams.get("kb")) * 1024) + REST : PAGES[u.searchParams.get("name")!]!);
            const size = Number(u.searchParams.get("chunk") ?? page.length);
            res.writeHead(200, "OK", { "Content-Type": "text/html; charset=utf-8" });
            for (let i = 0; i < page.length; i += size) res.write(page.subarray(i, i + size));
            res.end();
            return;
          }
          if (u.pathname === "/whole") {
            // Remix 2 (its node adapter): setHeader, a Content-Length, one end().
            const body = HEAD + REST;
            res.statusCode = 200;
            res.setHeader("content-type", "text/html");
            res.setHeader("content-length", Buffer.byteLength(body));
            res.end(body);
            return;
          }
          if (u.pathname === "/transformed") {
            server.transformIndexHtml("/", HEAD + REST).then((html) => {
              res.setHeader("content-type", "text/html");
              // Split right inside the client's URL: the check must still see it.
              const at = html.indexOf(CLIENT_URL) + 5;
              res.write(html.slice(0, at));
              res.end(html.slice(at));
            }, next);
            return;
          }
          if (u.pathname === "/csp") {
            // A page served with the enforced (`p`, repeatable) and report-only (`ro`) policies given.
            res.setHeader("content-type", "text/html");
            const enforced = u.searchParams.getAll("p");
            if (enforced.length) res.setHeader("content-security-policy", enforced);
            if (u.searchParams.has("ro")) res.setHeader("content-security-policy-report-only", u.searchParams.get("ro")!);
            res.end(CSP_PAGE);
            return;
          }
          if (u.pathname === "/empty") {
            res.setHeader("content-type", "text/html");
            res.end();
            return;
          }
          const other = OTHER.find(([p]) => p === u.pathname);
          if (other) {
            res.setHeader("content-type", other[1]);
            if (other[3]) res.setHeader("content-encoding", other[3]);
            res.setHeader("content-length", other[2].length);
            res.end(other[2]);
            return;
          }
          next();
        });
      };
    },
  };
}

/** Bodies the middleware must pass byte for byte: [path, content-type, body, content-encoding?]. */
const OTHER: [string, string, Buffer, string?][] = [
  ["/data.json", "application/json", Buffer.from(JSON.stringify({ html: HEAD + REST }))],
  ["/route.data", "text/x-script", Buffer.from(`[{"_1":2},"root",{"html":"<!doctype html><html><head></head><body>"}]`)],
  ["/app.js", "text/javascript", Buffer.from(`export const page = ${JSON.stringify(HEAD + REST)};\n`)],
  ["/gz", "text/html; charset=utf-8", gzipSync(Buffer.from(HEAD + REST)), "gzip"],
];

const CSP_PAGE = `<!doctype html><html><head><script nonce="n0nce">window.ok=1</script></head><body>x</body></html>`;
const warnings: string[] = [];
function silentLogger() {
  const nop = () => {};
  return { info: nop, warn: nop, warnOnce: nop, error: nop, clearScreen: nop, hasErrorLogged: () => false, hasWarned: false };
}

let root: string;
let server: ViteDevServer;
let http: Server;
let url: string;

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-ssr-html-"));
  writeFileSync(path.join(root, "index.html"), '<!doctype html><html><head><title>SPA</title></head><body><div id="root"></div></body></html>');
  server = await createServer({
    root,
    configFile: false,
    logLevel: "warn",
    customLogger: { ...silentLogger(), warn: (msg: string) => void warnings.push(msg) },
    appType: "custom",
    plugins: [inspa(), ssrFramework()],
    server: { middlewareMode: true, hmr: false },
  });
  http = createHttpServer(server.middlewares);
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});

afterAll(async () => {
  http?.close();
  await server?.close();
  rmSync(root, { recursive: true, force: true });
});

const bytesOf = async (res: Response) => Buffer.from(await res.arrayBuffer());

describe("Content-Security-Policy on the page", () => {
  const csp = async (...policies: string[]) => {
    const q = new URLSearchParams(policies.map((p) => (p.startsWith("RO ") ? ["ro", p.slice(3)] : ["p", p])));
    const res = await fetch(`${url}/csp?${q}`);
    return { body: await res.text(), header: res.headers.get("content-security-policy") };
  };
  const nonced = (nonce: string) => CSP_PAGE + TAG.replace("<script", `<script nonce="${nonce}"`);

  it("nonce with 'strict-dynamic', and nonce only: the tag carries the response's own nonce; the header is untouched", async () => {
    const strict = await csp("script-src 'nonce-n0nce' 'strict-dynamic'");
    expect(strict.body).toBe(nonced("n0nce"));
    expect(strict.header).toBe("script-src 'nonce-n0nce' 'strict-dynamic'");
    expect((await csp("default-src 'self'; script-src-elem 'nonce-abc123'")).body).toBe(nonced("abc123"));
    // Never carried over: the next response's nonce is its own.
    expect((await csp("script-src 'nonce-other'")).body).toBe(nonced("other"));
    expect(warnings).toEqual([]);
  });

  it("no CSP, a policy that allows the page's origin, and report-only policies: unchanged behaviour", async () => {
    expect((await csp()).body).toBe(CSP_PAGE + TAG);
    expect((await csp("script-src 'self'")).body).toBe(CSP_PAGE + TAG);
    expect((await csp("RO script-src 'nonce-zz' 'strict-dynamic'")).body).toBe(CSP_PAGE + TAG);
    expect((await csp("RO script-src 'none'")).body).toBe(CSP_PAGE + TAG);
    expect(warnings).toEqual([]);
  });

  it("two policies with different nonces, or hash only: no tag that would be blocked, and one warning per dev server", async () => {
    expect((await csp("script-src 'nonce-aaa'", "script-src 'nonce-bbb'")).body).toBe(CSP_PAGE);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("script-src");
    expect(warnings[0]).toContain("same nonce");
    expect((await csp("script-src 'sha256-abc='")).body).toBe(CSP_PAGE);
    expect((await csp("default-src 'none'")).body).toBe(CSP_PAGE);
    expect(warnings).toHaveLength(1); // once per session
  });
});

describe("the client in a server-rendered page (dev server)", () => {
  it("appends the tag after the last byte of every page, in any chunking, and changes nothing else", async () => {
    for (const name of Object.keys(PAGES)) {
      const page = Buffer.from(PAGES[name]!);
      for (const chunk of [1, 2, 3, 7, 64, 4096, page.length]) {
        const got = await bytesOf(await fetch(`${url}/page?name=${encodeURIComponent(name)}&chunk=${chunk}`));
        expect([name, chunk, got.equals(Buffer.concat([page, Buffer.from(TAG)]))]).toEqual([name, chunk, true]);
      }
    }
  });

  it("2 MB of inlined CSS in the head, streamed in 4 KiB chunks: the same", async () => {
    const got = await bytesOf(await fetch(`${url}/page?kb=2048&chunk=4096`));
    expect(got.equals(Buffer.from(bigHead(2048 * 1024) + REST + TAG))).toBe(true);
  });

  it("a page sent whole with a Content-Length: the stale length is dropped", async () => {
    const res = await fetch(`${url}/whole`);
    expect(res.headers.get("content-length")).toBeNull();
    expect(await res.text()).toBe(HEAD + REST + TAG);
  });

  it("serves the client module the tag points at", async () => {
    const res = await fetch(`${url}${CLIENT_URL}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("__INSPA__");
  });

  it("leaves other responses byte for byte (JSON, .data, JS, gzip), fragments fetched by a script, and an empty page", async () => {
    for (const [p, , body] of OTHER) {
      const res = await fetch(`${url}${p}`);
      const got = await bytesOf(res);
      // fetch undoes the gzip: compare with the original page for that one.
      expect([p, got.equals(p === "/gz" ? Buffer.from(HEAD + REST) : body)]).toEqual([p, true]);
      if (p !== "/gz") expect(res.headers.get("content-length")).toBe(String(body.length));
    }
    const fragment = await fetch(`${url}/page?name=no%20doctype`, { headers: { "sec-fetch-dest": "empty" } });
    expect(await fragment.text()).toBe(PAGES["no doctype"]);
    expect(await (await fetch(`${url}/empty`)).text()).toBe("");
  });

  it("one client, never two: a page that already loads it gets nothing, even with its URL split across chunks", async () => {
    const html = await (await fetch(`${url}/transformed`)).text();
    expect(html.split(CLIENT_URL).length - 1).toBe(1);
  });
});

