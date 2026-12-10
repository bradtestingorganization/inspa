/**
 * The run cards' verbs (#12), through the real server: `POST /api/runs/approve|reject|answer|resolve` bodies are
 * checked by the router. Each body the command's schema refuses gets the reply the route itself gives (ROUTE_REFUSALS:
 * RUN_REFUSALS), which this test proves by sending the same bytes to the bare edit-api handler, with no check in front;
 * the one documented difference is an approve or reject `id` that is a string but no run id: still the route's 400
 * `invalid-request`, in words that name the rule instead of quoting the id (#1572). A body that is not JSON is still the route's; a valid body reaches the handler, which reads the
 * stashed copy.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FakeAgent } from "@inspa/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CHECKED_BODY_LIMITS,
  CHECKED_WRITES,
  EMPTY_AS_OBJECT,
  HELD_ID_REQUIRED,
  MAX_CHECKED_BODY,
  ROUTE_REFUSALS,
  RUN_BODY_NOT_OBJECT,
} from "./command-check.js";
import { createEditApi } from "./edit-api.js";
import { MAX_EDIT_BODY } from "./edit-routes/shared.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const RUNS = ["runs.approve", "runs.reject", "runs.answer", "runs.resolve"] as const;
const RUN_ID = "0b5c2f4e-8d1a-4c3e-9f7a-2e6d1b0c9a84";

let root: string;
let server: InspaServer;
let bare: Server;
let barePort: number;

beforeAll(async () => {
  process.env.INSPA_AGENT = "fake";
  root = mkdtempSync(join(tmpdir(), "inspa-checked-runs-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  writeFileSync(join(root, "README.md"), "hi\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://127.0.0.1:9/", port: 0, projectRoot: root, edit: { root } });
  // The same routes with nothing in front: what the route answers on its own.
  const handle = createEditApi({ root, agent: () => new FakeAgent() });
  bare = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!handle(req, res, url.pathname)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => bare.listen(0, "127.0.0.1", r));
  barePort = (bare.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((r) => bare.close(() => r()));
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

type Reply = { status: number; json: Record<string, unknown> };

function send(port: number, path: string, body: string): Promise<Reply> {
  return new Promise((ok, fail) => {
    const headers = { host: `127.0.0.1:${port}`, "content-type": "application/json", "x-inspa-token": server.token };
    const req = request({ host: "127.0.0.1", port, method: "POST", path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, json: JSON.parse(text) as Record<string, unknown> }));
    });
    req.on("error", fail);
    req.end(body);
  });
}

/** Send `body` as JSON; `{ raw }` sends that text as it is. */
const text = (body: unknown) => (body && typeof body === "object" && "raw" in body ? String(body.raw) : JSON.stringify(body));
const routed = (path: string, body: unknown) => send(server.port, path, text(body));
const own = (path: string, body: unknown) => send(barePort, path, text(body));
const refused = (error: string) => ({ status: 400, json: { ok: false, error, reason: "invalid-request" } });

describe("the run cards' verbs are checked by the router, in the routes' words (#12)", () => {
  it("lists the four writes as checked, reading an empty body as {}, with the routes' refusals", () => {
    for (const name of RUNS) {
      expect(CHECKED_WRITES.has(name), name).toBe(true);
      expect(EMPTY_AS_OBJECT.has(name), name).toBe(true);
      expect(ROUTE_REFUSALS.has(name), name).toBe(true);
    }
  });

  it.each([
    ["/api/runs/approve", { raw: "" }],
    ["/api/runs/approve", {}],
    ["/api/runs/approve", { id: "" }],
    ["/api/runs/approve", { id: 7 }],
    ["/api/runs/approve", null],
    ["/api/runs/approve", []],
    ["/api/runs/approve", "abc"],
    ["/api/runs/reject", {}],
    ["/api/runs/reject", { id: null }],
    ["/api/runs/reject", { raw: "" }],
  ])("refuses %s %j as the route does: 400 id is required", async (path, body) => {
    const reply = await routed(path, body);
    expect(reply).toEqual(refused(HELD_ID_REQUIRED));
    expect(reply).toEqual(await own(path, body));
  });

  it.each([
    [{ raw: "" }],
    [{ runId: RUN_ID, questionId: "q1", answer: "   " }],
    [{ runId: RUN_ID, questionId: "q1" }],
    [{ runId: "../x", questionId: "q1", answer: "Every tab" }],
    [{ runId: RUN_ID, questionId: "", answer: "Every tab" }],
    [{ runId: RUN_ID, questionId: "q1", answer: "x".repeat(2001) }],
    [[]],
  ])("refuses POST /api/runs/answer %j in the route's words", async (body) => {
    const reply = await routed("/api/runs/answer", body);
    expect(reply.status).toBe(400);
    expect(reply.json).toMatchObject({ ok: false, reason: "invalid-request" });
    expect(String(reply.json.error)).not.toMatch(/invalid request/);
    expect(reply).toEqual(await own("/api/runs/answer", body));
  });

  it.each([
    [{ kind: "merge", runId: RUN_ID, choice: "undo-step" }],
    [{ kind: "failure", runId: RUN_ID, choice: "keep-ours" }],
    [{ kind: "other", runId: RUN_ID, choice: "fix" }],
    [{ kind: "merge", choice: "keep-ours" }],
    [{ kind: "merge", runId: "has space", choice: "keep-ours" }],
    [{}],
    [{ raw: "" }],
  ])("refuses POST /api/runs/resolve %j in the route's words", async (body) => {
    const reply = await routed("/api/runs/resolve", body);
    expect(reply.status).toBe(400);
    expect(reply.json).toMatchObject({ ok: false, reason: "invalid-request" });
    expect(reply).toEqual(await own("/api/runs/resolve", body));
  });

  it.each([["/api/runs/answer"], ["/api/runs/resolve"]])("refuses a %s body that is not an object as the route does", async (path) => {
    for (const body of [null, "abc", 7, false]) {
      const reply = await routed(path, body);
      expect(reply, JSON.stringify(body)).toEqual(refused(RUN_BODY_NOT_OBJECT));
      expect(reply).toEqual(await own(path, body));
    }
  });

  it("leaves a body that is not JSON to the route", async () => {
    for (const path of ["/api/runs/approve", "/api/runs/reject", "/api/runs/answer", "/api/runs/resolve"]) {
      const reply = await routed(path, { raw: "{nope" });
      expect(reply.status, path).toBe(400);
      expect(String(reply.json.error)).toMatch(/^Body must be JSON/);
      expect(reply).toEqual(await own(path, { raw: "{nope" }));
    }
  });

  it("refuses an approve or reject id that is no run id with the route's 400, without quoting the id", async () => {
    for (const [path, name] of [
      ["/api/runs/approve", "runs.approve"],
      ["/api/runs/reject", "runs.reject"],
    ] as const) {
      for (const id of ["../../HEAD", "has space", "x".repeat(65), "-lead"]) {
        const reply = await routed(path, { id });
        expect(reply.status, `${path} ${id}`).toBe(400);
        expect(reply.json).toMatchObject({ ok: false, reason: "invalid-request" });
        expect(String(reply.json.error)).toMatch(new RegExp(`^${name.replace(".", "\\.")}: invalid request: "id": `));
        // Never quote the body back (#1572).
        expect(String(reply.json.error)).not.toContain(id);
        // The route refused it too (core held-runs.ts `ID_RE`, the same rule), but quoted the id.
        const before = await own(path, { id });
        expect(before).toMatchObject({ status: 400, json: { ok: false, reason: "invalid-request" } });
        expect(String(before.json.error)).toContain(JSON.stringify(id));
      }
    }
  });

  it("reads a body over the check's usual cap up to the route's own limit, as the route does (#12 over-cap)", async () => {
    for (const name of RUNS) expect(CHECKED_BODY_LIMITS.get(name), name).toBe(MAX_EDIT_BODY);
    // Valid JSON padded past 1 MiB with whitespace: the route reads it up to MAX_EDIT_BODY and answers the run.
    const pad = " ".repeat(MAX_CHECKED_BODY + 1);
    const bodies: [string, string][] = [
      ["/api/runs/approve", `{"id":"${RUN_ID}"${pad}}`],
      ["/api/runs/reject", `{"id":"${RUN_ID}"${pad}}`],
      ["/api/runs/answer", `{"runId":"${RUN_ID}","questionId":"q1","answer":"Every tab"${pad}}`],
      ["/api/runs/resolve", `{"kind":"merge","runId":"${RUN_ID}","choice":"keep-ours"${pad}}`],
    ];
    for (const [path, body] of bodies) {
      const reply = await routed(path, { raw: body });
      expect(reply.status, path).toBe(404);
      expect(reply).toEqual(await own(path, { raw: body }));
    }
    // An over-cap body the schema refuses is still refused in the route's words.
    const missing = await routed("/api/runs/approve", { raw: `{}${pad}` });
    expect(missing).toEqual(refused(HELD_ID_REQUIRED));
    expect(missing).toEqual(await own("/api/runs/approve", { raw: `{}${pad}` }));
    // Over the route's own limit: the route's too-large refusal (with nothing in front, the route drops the
    // connection mid-upload instead, so there is no reply to compare).
    const huge = { raw: " ".repeat(MAX_EDIT_BODY + 1) };
    for (const [path] of bodies) {
      const over = await routed(path, huge);
      expect(over.status, path).toBe(400);
      expect(over.json).toMatchObject({ ok: false, error: "Request body is too large" });
    }
  });

  it("hands a valid body on: the handler reads the stashed copy and answers it as before", async () => {
    for (const path of ["/api/runs/approve", "/api/runs/reject"]) {
      const reply = await routed(path, { id: RUN_ID });
      expect(reply.status, path).toBe(404);
      expect(reply.json).toMatchObject({ ok: false, reason: "not-found" });
      expect(reply).toEqual(await own(path, { id: RUN_ID }));
    }
    const answer = { runId: RUN_ID, questionId: "q1", answer: "Every tab" };
    expect(await routed("/api/runs/answer", answer)).toEqual({ status: 404, json: { ok: false, error: "No such run.", reason: "not-found" } });
    const merge = { kind: "merge", runId: RUN_ID, choice: "keep-ours" };
    expect(await routed("/api/runs/resolve", merge)).toEqual(await own("/api/runs/resolve", merge));
    expect((await routed("/api/runs/resolve", merge)).status).toBe(404);
    const failure = { kind: "failure", runId: RUN_ID, choice: "undo-step" };
    const picked = await routed("/api/runs/resolve", failure);
    expect(picked.status).toBe(409);
    expect(picked.json).toMatchObject({ ok: false, reason: "not-failed" });
  });
});
