// #243: a request naming a state is answered from that state's fixtures; other requests reach the app.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { serializeFixturesFile, type Fixture } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fixturesFilePath, type ProxyHandle, STATE_HEADER, startProxy, stripStateParam } from "./index.js";

const ROWS = [1, 2, 3, 4, 5].map((n) => ({ id: `inv_${n}`, customer: `Customer ${n}`, total: n * 10 }));
const UPSTREAM_ROWS = [{ id: "inv_live", customer: "Live upstream", total: 1 }];

const fixture = (over: Partial<Fixture> = {}): Fixture => ({
  method: "GET",
  urlPattern: "/api/invoices",
  status: 200,
  headers: { "content-type": "application/json" },
  body: ROWS,
  recordedAt: "2026-11-29T00:00:00.000Z",
  from: "http://127.0.0.1",
  ...over,
});

interface Seen {
  url: string;
  headers: IncomingHttpHeaders;
}

function startUpstream(seen: Seen[]): Promise<{ server: Server; target: string }> {
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url ?? "/", headers: req.headers });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(UPSTREAM_ROWS));
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ server, target: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })),
  );
}

function get(base: string, pathname: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: IncomingHttpHeaders; text: string }> {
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

let root: string;
let proxy: ProxyHandle | null = null;
let upstream: Server | null = null;
let seen: Seen[] = [];

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-states-"));
  seen = [];
});

afterEach(async () => {
  await proxy?.close();
  if (upstream) {
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream!.close(() => resolve()));
  }
  proxy = null;
  upstream = null;
  rmSync(root, { recursive: true, force: true });
});

async function setUp(files: Record<string, Fixture[]> = { default: [fixture()] }, loadingDelayMs = 300) {
  mkdirSync(path.join(root, "inspa", "fixtures"), { recursive: true });
  for (const [name, list] of Object.entries(files)) writeFileSync(fixturesFilePath(root, name), serializeFixturesFile(name, list));
  const up = await startUpstream(seen);
  upstream = up.server;
  proxy = await startProxy({
    target: up.target,
    root,
    fixtures: { file: fixturesFilePath(root, "default"), mode: "off" },
    stateLoadingDelayMs: loadingDelayMs,
    onRequestError: () => {},
  });
  return proxy.url;
}

describe("proxy states per frame (#243)", () => {
  it("the empty state gets [], a request with no state gets the real upstream body", async () => {
    const base = await setUp();
    const empty = await get(base, "/api/invoices", { [STATE_HEADER]: "empty" });
    const live = await get(base, "/api/invoices");
    expect(empty.status).toBe(200);
    expect(JSON.parse(empty.text)).toEqual([]);
    expect(live.status).toBe(200);
    expect(JSON.parse(live.text)).toEqual(UPSTREAM_ROWS);
    // Only the request with no state reached the app.
    expect(seen.map((s) => s.url)).toEqual(["/api/invoices"]);
  });

  it("the error state answers 500 with a plain body", async () => {
    const base = await setUp();
    const res = await get(base, "/api/invoices", { [STATE_HEADER]: "error" });
    expect(res.status).toBe(500);
    expect(res.headers["content-type"]).toMatch(/^text\/plain/);
    expect(res.text).toBe("Internal Server Error");
    expect(seen).toHaveLength(0);
  });

  it("the loading state does not answer before its delay, then answers as recorded", async () => {
    const base = await setUp(undefined, 400);
    const started = Date.now();
    let answeredAt = 0;
    const pending = get(base, "/api/invoices", { [STATE_HEADER]: "loading" }).then((r) => {
      answeredAt = Date.now();
      return r;
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(answeredAt).toBe(0);
    const res = await pending;
    expect(answeredAt - started).toBeGreaterThanOrEqual(390);
    expect(JSON.parse(res.text)).toEqual(ROWS);
    expect(seen).toHaveLength(0);
  });

  it("a frame's page URL names the state for every call it makes (Referer), and the parameter never reaches the app", async () => {
    const base = await setUp();
    const viaReferer = await get(base, "/api/invoices", { referer: `${base}/invoices?__inspa_state=empty` });
    expect(JSON.parse(viaReferer.text)).toEqual([]);
    const viaQuery = await get(base, "/api/invoices?__inspa_state=error");
    expect(viaQuery.status).toBe(500);
    await get(base, "/invoices?tab=open&__inspa_state=empty");
    expect(seen.map((s) => s.url)).toEqual(["/invoices?tab=open"]);
  });

  it("the header is not forwarded, and an unmatched request in a state still reaches the app", async () => {
    const base = await setUp();
    const res = await get(base, "/api/customers", { [STATE_HEADER]: "empty" });
    expect(JSON.parse(res.text)).toEqual(UPSTREAM_ROWS);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.headers[STATE_HEADER]).toBeUndefined();
  });

  it("any other id is a fixtures file answered as recorded; an unknown id changes nothing", async () => {
    const base = await setUp({ default: [fixture()], staging: [fixture({ body: [{ id: "inv_staging" }] })] });
    const staging = await get(base, "/api/invoices", { [STATE_HEADER]: "staging" });
    expect(JSON.parse(staging.text)).toEqual([{ id: "inv_staging" }]);
    expect(staging.headers["x-inspa-fixture"]).toBe("staging");
    const unknown = await get(base, "/api/invoices", { [STATE_HEADER]: "nope" });
    expect(JSON.parse(unknown.text)).toEqual(UPSTREAM_ROWS);
    const bad = await get(base, "/api/invoices", { [STATE_HEADER]: "../etc" });
    expect(JSON.parse(bad.text)).toEqual(UPSTREAM_ROWS);
  });

  it("works as the launcher starts the proxy (no fixtures option): states read inspa/fixtures/default.json", async () => {
    mkdirSync(path.join(root, "inspa", "fixtures"), { recursive: true });
    writeFileSync(fixturesFilePath(root, "default"), serializeFixturesFile("default", [fixture()]));
    const up = await startUpstream(seen);
    upstream = up.server;
    proxy = await startProxy({ target: up.target, root, onRequestError: () => {} });
    expect(proxy.fixtures).toBeNull();
    expect(JSON.parse((await get(proxy.url, "/api/invoices", { [STATE_HEADER]: "empty" })).text)).toEqual([]);
    expect(JSON.parse((await get(proxy.url, "/api/invoices")).text)).toEqual(UPSTREAM_ROWS);
    expect(seen).toHaveLength(1);
  });

  it("inspa fixtures export-msw writes handlers.ts only when asked", async () => {
    const { runFixtures } = await import("../fixtures-cli.js");
    const out: string[] = [];
    const err: string[] = [];
    const io = { out: (t: string) => out.push(t), err: (t: string) => err.push(t) };
    expect(runFixtures(["export-msw"], io, root)).toBe(1);
    expect(err.join("")).toContain("does not exist");
    expect(existsSync(path.join(root, "handlers.ts"))).toBe(false);
    mkdirSync(path.join(root, "inspa", "fixtures"), { recursive: true });
    writeFileSync(fixturesFilePath(root, "default"), serializeFixturesFile("default", [fixture()]));
    expect(runFixtures(["export-msw", "--out", "src/mocks/handlers.ts"], io, root)).toBe(0);
    const text = readFileSync(path.join(root, "src", "mocks", "handlers.ts"), "utf8");
    expect(text).toContain("http.get('/api/invoices'");
    expect(text).toContain("'error': [");
    expect(out.join("")).toContain(`MSW handlers for 1 fixture in ${path.join("src", "mocks", "handlers.ts")}`);
  });

  it("stripStateParam keeps the rest of the URL", () => {
    expect(stripStateParam("/a?__inspa_state=empty")).toBe("/a");
    expect(stripStateParam("/a?x=1&__inspa_state=empty#h")).toBe("/a?x=1#h");
    expect(stripStateParam("/a?x=1")).toBe("/a?x=1");
  });
});
