// #242: the proxy records API responses as fixtures and answers from them when the backend is gone.
// The upstream is a local fake on a free port; nothing here calls a real backend.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeSecret } from "../../test-secrets.js";
import { FIXTURE_HEADER, fixturesFilePath, importHarFile, startProxy, type ProxyHandle } from "./index.js";

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
}

function call(base: string, pathname: string, method = "GET"): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(base + pathname, { method, agent: false, headers: { "sec-fetch-dest": "empty" } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

/** Built at run time (CLAUDE.md: never commit a literal shaped like a credential). */
const fakeJwt = () => ["eyJ" + "hbGciOiJIUzI1NiJ9", "eyJ" + "zdWIiOiIxMjM0NTY3ODkwIn0", "c2lnbmF0dXJlLXBhcnQtb2YtdGhlLXRva2Vu"].join(".");
const fakeGoogleKey = () => "AI" + "za" + "Sy" + "B1c2D3e4F5g6H7i8J9k0L1m2N3o4P5q";

const INVOICES = { invoices: [{ id: "inv_1", customer: "Acme", total: 120 }] };

/** A stand-in for the app's dev server with its API behind it. `broken`: the API answers 503. */
function startUpstream(state: { broken: boolean; hits: number }, port = 0): Promise<{ server: Server; target: string }> {
  const server = http.createServer((req, res) => {
    state.hits += 1;
    const url = (req.url ?? "/").split("?")[0];
    if (url === "/") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<!doctype html><html><head></head><body>app</body></html>");
      return;
    }
    if (state.broken) {
      res.writeHead(503, { "Content-Type": "text/plain" });
      res.end("backend down");
      return;
    }
    if (url === "/api/invoices") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Set-Cookie": "sid=s3cr3t; HttpOnly", "X-Trace": "t-1" });
      res.end(JSON.stringify(INVOICES));
      return;
    }
    if (url === "/api/me") {
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ name: "Ada", apiKey: fakeSecret("stripe-live"), pat: fakeSecret("github-pat", "A1b2C3d4E5f6G7h8I9j0K1l2") }));
      return;
    }
    if (url === "/app.js") {
      res.writeHead(200, { "Content-Type": "text/javascript" });
      res.end("console.log('app')");
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, target: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })));
}

const stop = (server: Server) =>
  new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });

let root: string;
let file: string;
let proxy: ProxyHandle | null = null;
let upstream: Server | null = null;
const state = { broken: false, hits: 0 };

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-fixtures-"));
  file = fixturesFilePath(root, "default");
  state.broken = false;
  state.hits = 0;
});

afterEach(async () => {
  await proxy?.close();
  if (upstream?.listening) await stop(upstream);
  proxy = null;
  upstream = null;
  rmSync(root, { recursive: true, force: true });
});

async function setUp(mode: "record" | "replay" | "fallback") {
  const up = await startUpstream(state);
  upstream = up.server;
  proxy = await startProxy({ target: up.target, root, fixtures: { file, mode }, onRequestError: () => {} });
  return up.target;
}

/** Wait for the recorder to write the file (it writes when the response has ended). */
async function recorded(count: number): Promise<{ fixtures: Array<Record<string, unknown>> }> {
  for (let i = 0; i < 50; i++) {
    try {
      const data = JSON.parse(readFileSync(file, "utf8"));
      if (data.fixtures.length >= count) return data;
    } catch {
      // not written yet
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("fixtures were not written");
}

describe("proxy fixtures (#242)", () => {
  it("records /api/invoices, then replays it with the upstream stopped; an unrecorded path gets a 502 naming no fixture", async () => {
    await setUp("record");
    const live = await call(proxy!.url, "/api/invoices?b=2&a=1");
    expect(live.status).toBe(200);
    expect(JSON.parse(live.text)).toEqual(INVOICES);
    // Pages and scripts pass through and are not recorded.
    expect((await call(proxy!.url, "/app.js")).status).toBe(200);
    await call(proxy!.url, "/api/me");

    const data = await recorded(2);
    expect(file).toBe(path.join(root, "inspa", "fixtures", "default.json"));
    expect(data).toMatchObject({ version: 1, name: "default" });
    expect(data.fixtures.map((f) => f.urlPattern)).toEqual(["/api/invoices?a=1&b=2", "/api/me"]);
    expect(data.fixtures[0]).toMatchObject({ method: "GET", status: 200, headers: { "content-type": "application/json; charset=utf-8" }, body: INVOICES });
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("s3cr3t");
    expect(text.toLowerCase()).not.toContain("set-cookie");
    expect(text).not.toContain(fakeSecret("stripe-live"));
    expect(text).not.toContain("A1b2C3d4E5f6G7h8I9j0K1l2");
    expect((data.fixtures[1]!.body as Record<string, unknown>).name).toBe("Ada");

    // The backend goes away; replay answers from the fixtures alone.
    await stop(upstream!);
    proxy!.fixtures!.setMode("replay");
    const replayed = await call(proxy!.url, "/api/invoices?a=1&b=2");
    expect(replayed.status).toBe(200);
    expect(replayed.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(replayed.headers[FIXTURE_HEADER]).toBe("default");
    expect(JSON.parse(replayed.text)).toEqual(INVOICES);
    const created = await call(proxy!.url, "/api/me");
    expect(created.status).toBe(201);

    const missing = await call(proxy!.url, "/api/customers");
    expect(missing.status).toBe(502);
    expect(missing.headers["content-type"]).toMatch(/^text\/plain/);
    expect(missing.text).toContain("no fixture matched GET /api/customers");
  });

  it("replay answers a recorded request without touching the upstream, and forwards the rest", async () => {
    await setUp("record");
    await call(proxy!.url, "/api/invoices");
    await recorded(1);
    proxy!.fixtures!.setMode("replay");
    state.hits = 0;
    const replayed = await call(proxy!.url, "/api/invoices");
    expect(replayed.headers[FIXTURE_HEADER]).toBe("default");
    expect(state.hits).toBe(0);
    const page = await call(proxy!.url, "/");
    expect(page.status).toBe(200);
    expect(state.hits).toBe(1);
  });

  it("fallback serves the upstream when it is up, and the fixture when it is down or answers 5xx", async () => {
    await setUp("record");
    await call(proxy!.url, "/api/invoices");
    await recorded(1);
    // A hand edit of the file applies to the next request.
    const data = JSON.parse(readFileSync(file, "utf8"));
    data.fixtures[0].body = { invoices: [], from: "fixture" };
    writeFileSync(file, JSON.stringify(data));
    proxy!.fixtures!.setMode("fallback");

    const up = await call(proxy!.url, "/api/invoices");
    expect(up.headers[FIXTURE_HEADER]).toBeUndefined();
    expect(JSON.parse(up.text)).toEqual(INVOICES);

    state.broken = true;
    const fiveHundred = await call(proxy!.url, "/api/invoices");
    expect(fiveHundred.status).toBe(200);
    expect(fiveHundred.headers[FIXTURE_HEADER]).toBe("default");
    expect(JSON.parse(fiveHundred.text)).toEqual({ invoices: [], from: "fixture" });
    // A 5xx with no fixture passes through as the upstream sent it.
    expect((await call(proxy!.url, "/api/other")).status).toBe(503);

    await stop(upstream!);
    const down = await call(proxy!.url, "/api/invoices");
    expect(down.status).toBe(200);
    expect(JSON.parse(down.text)).toEqual({ invoices: [], from: "fixture" });
    const none = await call(proxy!.url, "/api/other");
    expect(none.status).toBe(502);
    expect(none.text).toContain("no fixture matched GET /api/other");
  });

  it("without fixtures the proxy is unchanged: no handle, the usual 502", async () => {
    const up = await startUpstream(state);
    upstream = up.server;
    proxy = await startProxy({ target: up.target, root, onRequestError: () => {} });
    expect(proxy.fixtures).toBeNull();
    await stop(upstream);
    const reply = await call(proxy.url, "/api/invoices");
    expect(reply.status).toBe(502);
    expect(reply.text).toContain("could not reach the dev server");
  });

  it("records a request whose query holds a token without the token, and replays it", async () => {
    await setUp("record");
    const jwt = fakeJwt();
    expect((await call(proxy!.url, `/api/me?access_token=${jwt}`)).status).toBe(201);
    const data = await recorded(1);
    expect(readFileSync(file, "utf8")).not.toContain(jwt);
    expect(data.fixtures[0]!.urlPattern).toMatch(/^\/api\/me\?access_token=%5Bredacted/);

    await stop(upstream!);
    proxy!.fixtures!.setMode("replay");
    const replayed = await call(proxy!.url, `/api/me?access_token=${jwt}`);
    expect(replayed.status).toBe(201);
    expect(replayed.headers[FIXTURE_HEADER]).toBe("default");
    expect(JSON.parse(replayed.text).name).toBe("Ada");
  });

  it("never overwrites a file that is not a fixtures file", async () => {
    await setUp("record");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "hand-written notes\n");
    await call(proxy!.url, "/api/invoices");
    await new Promise((r) => setTimeout(r, 100));
    expect(readFileSync(file, "utf8")).toBe("hand-written notes\n");
  });
});

describe("importHarFile (#242)", () => {
  it("turns a DevTools HAR into inspa/fixtures/<name>.json with the same rules", () => {
    const origin = "https://staging.ledgerly.test";
    const har = {
      log: {
        entries: [
          { _resourceType: "document", request: { method: "GET", url: `${origin}/` }, response: { status: 200, headers: [{ name: "content-type", value: "text/html" }], content: { mimeType: "text/html", text: "<html></html>" } } },
          {
            _resourceType: "fetch",
            startedDateTime: "2026-11-28T09:00:00.000Z",
            request: { method: "GET", url: `${origin}/api/invoices` },
            response: { status: 200, headers: [{ name: "content-type", value: "application/json" }, { name: "set-cookie", value: "sid=1" }], content: { mimeType: "application/json", text: JSON.stringify(INVOICES) } },
          },
        ],
      },
    };
    const harFile = path.join(root, "staging.har");
    writeFileSync(harFile, JSON.stringify(har));
    const result = importHarFile(harFile, root, { name: "staging" });
    expect(result).toEqual({ file: path.join(root, "inspa", "fixtures", "staging.json"), added: 1, total: 1 });
    const data = JSON.parse(readFileSync(result.file, "utf8"));
    expect(data.fixtures).toEqual([
      { method: "GET", urlPattern: "/api/invoices", status: 200, headers: { "content-type": "application/json" }, body: INVOICES, recordedAt: "2026-11-28T09:00:00.000Z", from: "har:staging.har" },
    ]);
    expect(() => importHarFile(harFile, root, { name: "../x" })).toThrow(/not a fixtures name/);
  });
});

describe("importHarFile with a token in a URL (#242)", () => {
  it("writes the URL without the key, and the proxy replays the request that carried it", async () => {
    const origin = "https://staging.ledgerly.test";
    const key = fakeGoogleKey();
    const har = {
      log: {
        entries: [
          { _resourceType: "fetch", request: { method: "GET", url: `${origin}/api/maps?q=paris&key=${key}` }, response: { status: 200, content: { mimeType: "application/json", text: JSON.stringify({ lat: 48.8 }) } } },
        ],
      },
    };
    const harFile = path.join(root, "staging.har");
    writeFileSync(harFile, JSON.stringify(har));
    const result = importHarFile(harFile, root, { name: "staging" });
    expect(readFileSync(result.file, "utf8")).not.toContain(key);

    // Replay with nothing running behind the proxy: the target port is a closed one.
    const up = await startUpstream(state);
    const target = up.target;
    await stop(up.server);
    proxy = await startProxy({ target, root, fixtures: { file: result.file, mode: "replay" }, onRequestError: () => {} });
    const replayed = await call(proxy.url, `/api/maps?key=${key}&q=paris`);
    expect(replayed.status).toBe(200);
    expect(replayed.headers[FIXTURE_HEADER]).toBe("staging");
    expect(JSON.parse(replayed.text)).toEqual({ lat: 48.8 });
  });
});

describe("inspa fixtures import (#242)", () => {
  it("writes the HAR's API responses and says how many", async () => {
    const { runFixtures } = await import("../fixtures-cli.js");
    const origin = "http://localhost:5173";
    const har = { log: { entries: [{ _resourceType: "xhr", request: { method: "GET", url: `${origin}/api/invoices` }, response: { status: 200, content: { mimeType: "application/json", text: JSON.stringify(INVOICES) } } }] } };
    writeFileSync(path.join(root, "local.har"), JSON.stringify(har));
    const out: string[] = [];
    const err: string[] = [];
    const io = { out: (t: string) => out.push(t), err: (t: string) => err.push(t) };
    expect(runFixtures(["import", "local.har", "--name", "local"], io, root)).toBe(0);
    expect(out.join("")).toContain(`1 fixture from local.har in ${path.join("inspa", "fixtures", "local.json")}`);
    expect(JSON.parse(readFileSync(path.join(root, "inspa", "fixtures", "local.json"), "utf8")).fixtures).toHaveLength(1);
    expect(runFixtures(["import", "missing.har"], io, root)).toBe(1);
    expect(err.join("")).toContain("does not exist");
  });
});
