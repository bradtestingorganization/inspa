/**
 * No error reply may hold any part of the request body (#1572).
 *
 * A malformed JSON body used to be answered with V8's `JSON.parse` message, which quotes about ten
 * characters of the input around the error. On a route that takes secrets, that is the start of a
 * pasted key in the reply. These tests post malformed JSON holding a marker to both local servers (the
 * editor's and the launcher's) and look for the marker in everything that goes out: the status line,
 * the headers, the reply body, and whatever the process logged meanwhile.
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BAD_JSON_MESSAGE } from "./http.js";
import { startLauncherServer } from "./launcher/server.js";
import type { ProjectSessions } from "./launcher/session.js";
import { startInspaServer } from "./server.js";
import { fakeSecret } from "../test-secrets.js";

const MARKER = fakeSecret("stripe-live", "QAPASTED_771a");
/** Malformed in the same way as the report: the marker sits where V8 quotes the input. */
const BODIES = [`{"values":{"K":${MARKER}}}`, `${MARKER}`, `{"a":1}${MARKER}`, `{"k":"${MARKER}`, `[${MARKER.slice(0, 9)}`];
/** Any run of the marker long enough to be a real leak (V8 quotes about ten characters). */
const PIECES = Array.from({ length: MARKER.length - 5 }, (_, i) => MARKER.slice(i, i + 6));

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-no-body-echo-")));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));

interface Wire {
  status: number;
  /** Everything the server put on the wire, as text: status line, raw headers, body. */
  all: string;
  body: string;
}

function send(url: string, method: string, route: string, body: string, headers: Record<string, string>): Promise<Wire> {
  const u = new URL(route, url);
  return new Promise((ok, fail) => {
    const req = request(
      { host: u.hostname, port: u.port, path: u.pathname, method, headers: { "content-type": "application/json", origin: u.origin, ...headers } },
      (res) => {
        const got: Buffer[] = [];
        res.on("data", (c: Buffer) => got.push(c));
        res.on("end", () => {
          const text = Buffer.concat(got).toString("utf8");
          ok({ status: res.statusCode ?? 0, body: text, all: [`${res.statusCode} ${res.statusMessage}`, ...res.rawHeaders, text].join("\n") });
        });
      },
    );
    req.on("error", fail);
    req.end(body);
  });
}

/** Everything the process writes while a test runs: console calls and direct stdout/stderr writes. */
let logged: string[] = [];
beforeEach(() => {
  logged = [];
  const keep = (...args: unknown[]) => void logged.push(args.map((a) => (a instanceof Error ? `${a.stack ?? a.message}` : typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation(keep);
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, "write").mockImplementation((chunk: unknown) => {
      logged.push(typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8"));
      return true;
    });
  }
});

const closers: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(closers.splice(0).map((close) => close()));
});

function expectNoMarker(what: string, text: string): void {
  for (const piece of PIECES) {
    if (text.includes(piece)) throw new Error(`${what} holds "${piece}", a piece of the request body:\n${text}`);
  }
}

describe("the editor's local server never answers with a piece of the request body (#1572)", () => {
  // The routes that passed JSON.parse's own message on, and one for each other way a body is read.
  const ROUTES: Array<[method: string, path: string, fixed: boolean]> = [
    ["POST", "/api/swap", true], // readJsonBody (http.ts), message passed on
    ["PUT", "/api/settings", false], // readJsonBody, the route's own words
    ["PUT", "/api/workspace", false],
    ["POST", "/api/tokens/rename", false],
    ["POST", "/api/tailwind-edit", true], // its own JSON.parse
    ["POST", "/api/icons/swap", true],
    ["POST", "/api/export-image", true],
    ["PUT", "/api/selection", false], // already had its own words
    ["POST", "/api/edit", false],
    ["POST", "/api/text-edit", false],
    ["POST", "/api/tokens/new", false],
  ];

  it.each(ROUTES)("%s %s", async (method, route, fixed) => {
    const root = mkdtempSync(path.join(tmp, "editor-"));
    const server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://127.0.0.1:9/", port: 0, projectRoot: root, edit: { root } });
    closers.push(() => server.close());
    let parsed = 0;
    for (const body of BODIES) {
      const res = await send(server.url, method, route, body, {});
      expectNoMarker(`${method} ${route} reply to ${JSON.stringify(body)}`, res.all);
      if (res.status === 400) parsed++;
      if (fixed && res.status === 400) expect(JSON.parse(res.body).error).toBe(BAD_JSON_MESSAGE);
    }
    // The route is there and did read the body; a 404 here would make the check above empty.
    expect(parsed, `${method} ${route} never answered 400`).toBe(BODIES.length);
    expectNoMarker(`the log after ${method} ${route}`, logged.join("\n"));
  });
});

describe("the launcher server never answers with a piece of the request body (#1572)", () => {
  /** Sessions that start nothing. */
  const sessions: ProjectSessions = { open: async () => Promise.reject(new Error("not in this test")), list: () => [], stop: async () => false, closeAll: async () => {} };

  it("every route that takes a body answers malformed JSON with fixed words", async () => {
    vi.stubEnv("INSPA_CONFIG_DIR", mkdtempSync(path.join(tmp, "config-")));
    const server = await startLauncherServer({ port: 0, version: "0.0.0", sessions });
    closers.push(() => server.close());
    // GitHub sign-in routes take no body and reach the network, so they are left out; every other
    // route that changes something is tried, including ones added after this test was written.
    const routes = server.routes.filter((r) => r.method !== "GET" && !r.path.includes("/github/") && !r.path.endsWith("/*"));
    expect(routes.map((r) => `${r.method} ${r.path}`)).toContain("POST /api/launcher/open");
    let bad = 0;
    for (const route of routes) {
      for (const body of BODIES) {
        const res = await send(server.url, route.method, route.path, body, { "x-inspa-token": server.token });
        expectNoMarker(`${route.method} ${route.path} reply to ${JSON.stringify(body)}`, res.all);
        if (res.status === 400 && res.body.includes(JSON.stringify(BAD_JSON_MESSAGE))) bad++;
      }
    }
    // /api/launcher/open and its siblings do read the body: the fixed sentence came back for them.
    expect(bad).toBeGreaterThanOrEqual(BODIES.length);
    const open = await send(server.url, "POST", "/api/launcher/open", BODIES[0]!, { "x-inspa-token": server.token });
    expect(open.status).toBe(400);
    expect(JSON.parse(open.body)).toEqual({ error: BAD_JSON_MESSAGE });
    expectNoMarker("the launcher's log", logged.join("\n"));
  });
});
