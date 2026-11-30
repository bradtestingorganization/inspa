// #242: the fixtures routes switch the app proxy between off, record, replay and fallback while Inspa runs.
// The upstream is a local fake on a free port; nothing here calls a real backend.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseArgs, UsageError } from "./args.js";
import { createFixturesApi } from "./fixtures-api.js";
import { FIXTURE_HEADER, fixturesFilePath, startProxy, type ProxyHandle } from "./proxy/index.js";

const INVOICES = { invoices: [{ id: "inv_1", customer: "Acme", total: 120 }] };

const listen = (server: Server): Promise<string> =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
const stop = (server: Server) =>
  new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });

async function send(base: string, pathname: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown>; headers: Headers }> {
  const res = await fetch(base + pathname, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "sec-fetch-dest": "empty" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(text);
  } catch {
    json = { text };
  }
  return { status: res.status, json, headers: res.headers };
}

let root: string;
let proxy: ProxyHandle | null;
let upstream: Server | null;
let api: Server | null;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-fixtures-api-"));
  proxy = upstream = api = null;
});

afterEach(async () => {
  await proxy?.close();
  for (const s of [upstream, api]) if (s?.listening) await stop(s);
  rmSync(root, { recursive: true, force: true });
});

/** The app's dev server, its proxy (fixtures off, as `inspa` opens it by default) and the fixtures routes. */
async function setUp(withProxy = true) {
  upstream = http.createServer((req, res) => {
    if ((req.url ?? "").startsWith("/api/invoices")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(INVOICES));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
  });
  const target = await listen(upstream);
  if (withProxy) proxy = await startProxy({ target, root, fixtures: { file: fixturesFilePath(root), mode: "off" }, onRequestError: () => {} });
  const handle = createFixturesApi({ root, control: () => proxy?.fixtures ?? null });
  api = http.createServer(async (req, res) => {
    if (!(await handle(req, res))) {
      res.writeHead(404);
      res.end();
    }
  });
  return { apiUrl: await listen(api), appUrl: proxy?.url ?? target };
}

async function waitForFile(count: number): Promise<void> {
  for (let i = 0; i < 50; i++) {
    try {
      if (JSON.parse(readFileSync(fixturesFilePath(root), "utf8")).fixtures.length >= count) return;
    } catch {
      // not written yet
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("the fixtures file was not written");
}

describe("fixtures routes (#242)", () => {
  it("records through the proxy, lists, then replays with the backend gone", async () => {
    const { apiUrl, appUrl } = await setUp();
    expect((await send(apiUrl, "/api/fixtures/mode", { mode: "replay" })).json).toEqual({ mode: "replay", name: "default", count: 0 });

    const started = await send(apiUrl, "/api/fixtures/record/start", {});
    expect(started.json).toEqual({ mode: "record", name: "default", count: 0 });
    expect((await send(appUrl, "/api/invoices")).json).toEqual(INVOICES);
    await waitForFile(1);

    // Stop goes back to the mode from before recording started.
    expect((await send(apiUrl, "/api/fixtures/record/stop", {})).json).toEqual({ mode: "replay", name: "default", count: 1 });
    const listed = await send(apiUrl, "/api/fixtures");
    expect(listed.status).toBe(200);
    expect(listed.json.name).toBe("default");
    expect(listed.json.fixtures).toEqual([expect.objectContaining({ method: "GET", urlPattern: "/api/invoices", status: 200 })]);
    expect(JSON.stringify(listed.json)).not.toContain("Acme");

    await stop(upstream!);
    const replayed = await send(appUrl, "/api/invoices");
    expect(replayed.status).toBe(200);
    expect(replayed.json).toEqual(INVOICES);
    expect(replayed.headers.get(FIXTURE_HEADER)).toBe("default");

    expect((await send(apiUrl, "/api/fixtures/mode", { mode: "off" })).json).toMatchObject({ mode: "off" });
    expect((await send(appUrl, "/api/invoices")).status).toBe(502);
  });

  it("refuses a bad mode, another file and a GET write; lists another file from disk", async () => {
    const { apiUrl } = await setUp();
    const bad = await send(apiUrl, "/api/fixtures/mode", { mode: "live" });
    expect(bad.status).toBe(400);
    expect(bad.json.reason).toBe("invalid-request");
    const other = await send(apiUrl, "/api/fixtures/record/start", { name: "staging" });
    expect(other.status).toBe(409);
    expect(other.json.reason).toBe("other-file");
    expect(proxy!.fixtures!.mode()).toBe("off");
    expect((await send(apiUrl, "/api/fixtures/mode")).status).toBe(405);
    expect((await send(apiUrl, "/api/fixtures?name=staging")).json).toEqual({ name: "staging", fixtures: [] });
    expect((await send(apiUrl, "/api/fixtures?name=Bad Name")).status).toBe(400);
  });

  it("uses the file this run opened (--fixtures-name) when a command names none", async () => {
    upstream = http.createServer((_req, res) => res.end("{}"));
    const target = await listen(upstream);
    proxy = await startProxy({ target, root, fixtures: { file: fixturesFilePath(root, "staging"), mode: "off" }, onRequestError: () => {} });
    const handle = createFixturesApi({ root, control: () => proxy?.fixtures ?? null });
    api = http.createServer((req, res) => void handle(req, res));
    const apiUrl = await listen(api);
    expect((await send(apiUrl, "/api/fixtures/record/start", {})).json).toEqual({ mode: "record", name: "staging", count: 0 });
    expect((await send(apiUrl, "/api/fixtures")).json).toEqual({ name: "staging", fixtures: [] });
    expect((await send(apiUrl, "/api/fixtures/record/start", { name: "default" })).json.reason).toBe("other-file");
  });

  it("answers 409 no-proxy to writes when the app is opened directly", async () => {
    const { apiUrl } = await setUp(false);
    const res = await send(apiUrl, "/api/fixtures/record/start", {});
    expect(res.status).toBe(409);
    expect(res.json.reason).toBe("no-proxy");
    expect((await send(apiUrl, "/api/fixtures")).json).toEqual({ name: "default", fixtures: [] });
  });
});

describe("--fixtures and --fixtures-name (#242)", () => {
  it("take a mode and a file name, only for the proxy", () => {
    expect(parseArgs(["--fixtures", "replay", "--fixtures-name", "staging"])).toMatchObject({ fixtures: "replay", fixturesName: "staging" });
    expect(parseArgs([]).fixtures).toBeUndefined();
    expect(() => parseArgs(["--fixtures", "live"])).toThrow(UsageError);
    expect(() => parseArgs(["--fixtures-name", "Bad Name"])).toThrow(UsageError);
    expect(() => parseArgs(["--fixtures", "record", "--no-proxy"])).toThrow(UsageError);
    expect(() => parseArgs(["doctor", "--fixtures", "replay"])).toThrow(UsageError);
  });
});
