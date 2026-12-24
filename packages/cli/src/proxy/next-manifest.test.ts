import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it } from "vitest";
import { startProxy, type ProxyHandle } from "./index.js";
import { isManifestError, mendManifest } from "./next-manifest.js";

let root = "";
let proxy: ProxyHandle | undefined;
let app: http.Server | undefined;
beforeEach(() => void (root = mkdtempSync(path.join(tmpdir(), "inspa-next-manifest-"))));
afterEach(async () => {
  await proxy?.close();
  app?.close();
  proxy = app = undefined;
  rmSync(root, { recursive: true, force: true });
});

const manifest = (text: string, dist = ".next") => {
  mkdirSync(path.join(root, dist), { recursive: true });
  const file = path.join(root, dist, "prerender-manifest.json");
  writeFileSync(file, text);
  return file;
};

it("two mixed saves are cut back to the last one, and anything else is left as it is", () => {
  expect(mendManifest(root)).toBe(false);
  const mixed = manifest(`{"routes":{"/a":{}}}{}}}`);
  const later = manifest(`{"routes":{}}"/b":{}}}`, ".next/dev");
  expect(mendManifest(root)).toBe(true);
  expect(readFileSync(mixed, "utf8")).toBe(`{"routes":{"/a":{}}}`);
  expect(readFileSync(later, "utf8")).toBe(`{"routes":{}}`);
  for (const text of [`{"routes":{}}`, `{"routes":{"/a"`, ""]) {
    manifest(text);
    expect(mendManifest(root)).toBe(true);
    expect(readFileSync(mixed, "utf8")).toBe(text);
  }
  expect(readdirSync(path.dirname(mixed)).sort()).toEqual(["dev", "prerender-manifest.json"]);
});

/** As `next dev`: a bare 500 while its manifest can't be read, and a page of its own error at /broken. */
async function open(): Promise<{ get(route: string): Promise<{ status: number; body: string }>; asked: string[] }> {
  const asked: string[] = [];
  app = http.createServer((req, res) => {
    asked.push(req.url!);
    const page = (status: number, body: string) => res.writeHead(status, { "content-type": "text/html" }).end(body);
    if (req.url === "/broken") return void page(500, "its own error");
    try {
      JSON.parse(readFileSync(path.join(root, ".next/prerender-manifest.json"), "utf8"));
      page(200, "the page");
    } catch {
      res.writeHead(500).end("Internal Server Error");
    }
  });
  await new Promise<void>((resolve) => app!.listen(0, "127.0.0.1", resolve));
  proxy = await startProxy({ target: `http://127.0.0.1:${(app.address() as AddressInfo).port}`, root });
  const get = (route: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      http
        .get(proxy!.url + route, { headers: { "sec-fetch-dest": "iframe" } }, (res) => {
          let body = "";
          res.on("data", (b) => (body += b)).on("end", () => resolve({ status: res.statusCode!, body }));
        })
        .on("error", reject);
    });
  return { get, asked };
}

it("a page that Next.js can't answer for its mixed manifest is shown all the same", async () => {
  const file = manifest("{}");
  const { get, asked } = await open();
  expect((await get("/")).status).toBe(200);
  writeFileSync(file, `{"routes":{}}{}}}`);
  const both = await Promise.all([get("/a"), get("/b")]);
  expect(both.map((r) => r.status)).toEqual([200, 200]);
  expect(both[0]!.body).toContain("the page");
  // A page's own error is shown at once.
  asked.length = 0;
  expect((await get("/broken")).status).toBe(500);
  expect(asked).toEqual(["/broken"]);
});

it("a bare error that stays, or one of an app without Next.js, is passed on", async () => {
  const file = manifest("{}");
  const { get, asked } = await open();
  await get("/");
  writeFileSync(file, "");
  asked.length = 0;
  expect((await get("/a")).status).toBe(500);
  expect(asked).toHaveLength(4);
  rmSync(path.join(root, ".next"), { recursive: true });
  asked.length = 0;
  expect((await get("/a")).status).toBe(500);
  expect(asked).toHaveLength(1);
});

it("Next.js's own error page about its manifest is told from an app's error", () => {
  const html = { "content-type": "text/html; charset=utf-8" };
  const page = (message: string) => Buffer.from(`<script id="__NEXT_DATA__">{"err":{"name":"SyntaxError","source":"server","message":"${message}"}}</script>`);
  for (const message of ["Unexpected non-whitespace character after JSON at position 578 (line 1 column 579)", "Unexpected end of JSON input"]) {
    expect(isManifestError({ headers: html }, page(message))).toBe(true);
    expect(isManifestError({ headers: { ...html, "content-encoding": "gzip" } }, gzipSync(page(message)))).toBe(true);
  }
  expect(isManifestError({ headers: html }, page("price is not defined"))).toBe(false);
  expect(isManifestError({ headers: {} }, Buffer.from("Internal Server Error"))).toBe(true);
});
