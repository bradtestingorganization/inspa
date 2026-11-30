// #851: the proxy in front of a deployed preview or staging URL (`https:`). The upstream is a local https fake with a
// self-signed certificate made at test time (../../test/self-signed.ts); nothing here calls a real backend.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http, { type IncomingHttpHeaders } from "node:http";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { selfSigned, type SelfSigned } from "../../test/self-signed.js";
import { CLIENT_PATH, FIXTURE_HEADER, startProxy, type ProxyHandle } from "./index.js";

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
}

function call(base: string, pathname: string, headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(base + pathname, { agent: false, headers: { "sec-fetch-dest": "empty", ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

const INVOICES = { invoices: [{ id: "inv_1", customer: "Acme", total: 120 }] };

let tls: SelfSigned;
let upstream: https.Server | undefined;
let target = "";
let proxy: ProxyHandle | undefined;
let root = "";
const seen: Array<{ url: string; host?: string | undefined; origin?: string | undefined; referer?: string | undefined }> = [];

/** A stand-in for a deployed preview: a page, its API, a sign-in redirect to its own https origin, and a WebSocket. */
function startUpstream(): Promise<void> {
  const server = https.createServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    seen.push({ url: req.url ?? "/", host: req.headers.host, origin: req.headers.origin, referer: req.headers.referer });
    const url = (req.url ?? "/").split("?")[0];
    if (url === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html><head><title>Preview</title></head><body><h1>Invoices</h1></body></html>");
      return;
    }
    if (url === "/api/invoices") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Set-Cookie": "sid=abc; Path=/; Secure; HttpOnly; SameSite=Lax" });
      res.end(JSON.stringify(INVOICES));
      return;
    }
    if (url === "/account") {
      res.writeHead(302, { Location: `${target}/login?next=%2Faccount` });
      res.end();
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
  });
  // A raw WebSocket handshake answer, then an echo of whatever comes: enough to see bytes cross TLS both ways.
  server.on("upgrade", (req, socket) => {
    seen.push({ url: req.url ?? "/", host: req.headers.host, origin: req.headers.origin });
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    socket.on("data", (d: Buffer) => socket.write(d));
  });
  upstream = server;
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      target = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    }),
  );
}

async function stopUpstream(): Promise<void> {
  if (!upstream) return;
  const server = upstream;
  upstream = undefined;
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
}

beforeAll(() => {
  tls = selfSigned();
});
afterAll(() => tls?.dispose());

afterEach(async () => {
  await proxy?.close();
  proxy = undefined;
  await stopUpstream();
  if (root) rmSync(root, { recursive: true, force: true });
  root = "";
  seen.length = 0;
});

async function setUp(): Promise<string> {
  root = mkdtempSync(path.join(tmpdir(), "inspa-https-clone-"));
  await startUpstream();
  const file = path.join(root, "inspa", "fixtures", "default.json");
  proxy = await startProxy({ target, root, ca: tls.cert, fixtures: { file, mode: "record" }, onRequestError: () => {} });
  return file;
}

describe("proxy in front of an https preview (#851)", () => {
  it("loads the page over TLS with the overlay injected, and the upstream sees its own Host, Origin and Referer", async () => {
    await setUp();
    const page = await call(proxy!.url, "/", { "sec-fetch-dest": "document", referer: `${proxy!.url}/` });
    expect(page.status).toBe(200);
    expect(page.text).toContain("<h1>Invoices</h1>");
    expect(page.text).toMatch(new RegExp(`<script[^>]* type="module" src="${CLIENT_PATH}"></script>`));
    const host = new URL(target).host;
    expect(seen.at(-1)).toMatchObject({ url: "/", host, referer: `${target}/` });

    await call(proxy!.url, "/api/invoices", { origin: proxy!.url });
    expect(seen.at(-1)).toMatchObject({ url: "/api/invoices", host, origin: target });
  });

  it("sends API calls to the upstream, keeps its cookies on the proxy origin, and keeps its redirects in the proxy", async () => {
    await setUp();
    const api = await call(proxy!.url, "/api/invoices");
    expect(api.status).toBe(200);
    expect(api.headers[FIXTURE_HEADER]).toBeUndefined();
    expect(JSON.parse(api.text)).toEqual(INVOICES);
    expect(seen.filter((s) => s.url === "/api/invoices")).toHaveLength(1);
    // No Domain attribute is added, and Secure / HttpOnly / SameSite stay as the upstream sent them.
    expect(api.headers["set-cookie"]).toEqual(["sid=abc; Path=/; Secure; HttpOnly; SameSite=Lax"]);

    const signIn = await call(proxy!.url, "/account", { "sec-fetch-dest": "document" });
    expect(signIn.status).toBe(302);
    expect(signIn.headers.location).toBe(`${proxy!.url}/login?next=%2Faccount`);
  });

  it("passes a WebSocket upgrade to the upstream over TLS", async () => {
    await setUp();
    const port = new URL(proxy!.url).port;
    const socket = net.connect(Number(port), "127.0.0.1");
    const got: Buffer[] = [];
    socket.on("data", (d: Buffer) => got.push(d));
    socket.write(
      `GET /hmr HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
    );
    await expect.poll(() => Buffer.concat(got).toString("utf8")).toContain("101 Switching Protocols");
    socket.write("ping-851");
    await expect.poll(() => Buffer.concat(got).toString("utf8")).toContain("ping-851");
    socket.destroy();
    expect(seen.find((s) => s.url === "/hmr")).toMatchObject({ host: new URL(target).host, origin: target });
  });

  it("checks the upstream's certificate: one it does not trust is a 502, never a page", async () => {
    root = mkdtempSync(path.join(tmpdir(), "inspa-https-clone-"));
    await startUpstream();
    proxy = await startProxy({ target, root, onRequestError: () => {} });
    const page = await call(proxy.url, "/", { "sec-fetch-dest": "document" });
    expect(page.status).toBe(502);
    expect(seen).toHaveLength(0);
  });

  it("records the API, then answers from the fixture in fallback once the upstream is down", async () => {
    const file = await setUp();
    await call(proxy!.url, "/api/invoices");
    for (let i = 0; i < 50 && !readFixtures(file); i++) await new Promise((r) => setTimeout(r, 20));
    expect(readFixtures(file)?.fixtures).toHaveLength(1);
    proxy!.fixtures!.setMode("fallback");

    await stopUpstream();
    const down = await call(proxy!.url, "/api/invoices");
    expect(down.status).toBe(200);
    expect(down.headers[FIXTURE_HEADER]).toBe("default");
    expect(JSON.parse(down.text)).toEqual(INVOICES);
    // Recorded data stays on this machine: in the clone's inspa/fixtures/, with the session cookie left out.
    expect(file.startsWith(root)).toBe(true);
    expect(readFileSync(file, "utf8")).not.toContain("sid=abc");
  });
});

function readFixtures(file: string): { fixtures: unknown[] } | null {
  try {
    const data = JSON.parse(readFileSync(file, "utf8")) as { fixtures: unknown[] };
    return data.fixtures.length ? data : null;
  } catch {
    return null;
  }
}
