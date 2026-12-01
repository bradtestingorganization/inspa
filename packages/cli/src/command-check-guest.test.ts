/**
 * A guest's command and a run's question (#12), through the real server: `POST /api/guest/command` and
 * `POST /api/runs/ask` bodies are checked by the router. Each body the command's schema refuses gets the reply the
 * route itself gives (ROUTE_REFUSALS: guest-runs.ts `GUEST_REFUSALS`, command-check.ts `RUN_REFUSALS`), which this
 * test proves by sending the same bytes to the bare edit-api handler, with no check in front. A guest envelope is read
 * up to the route's own limit (CHECKED_BODY_LIMITS), so one over the check's usual 1 MiB still reaches the route.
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
import { CHECKED_BODY_LIMITS, CHECKED_WRITES, EMPTY_AS_OBJECT, MAX_CHECKED_BODY, ROUTE_REFUSALS, RUN_BODY_NOT_OBJECT } from "./command-check.js";
import { createEditApi } from "./edit-api.js";
import { MAX_EDIT_BODY } from "./edit-routes/shared.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const GUEST = "/api/guest/command";
const ASK = "/api/runs/ask";

let root: string;
let server: InspaServer;
let bare: Server;
let barePort: number;

beforeAll(async () => {
  process.env.INSPA_AGENT = "fake";
  root = mkdtempSync(join(tmpdir(), "inspa-checked-guest-"));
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

const from = { person: "Maya", role: "editor" };
const enqueue = { name: "runs.enqueue", input: { prompt: "tighter", selection: { src: "src/App.tsx:7:7" } } };

describe("a guest's command and a run's question are checked by the router, in the routes' words (#12)", () => {
  it("lists both writes as checked, reading an empty body as {}, with the routes' refusals", () => {
    for (const name of ["runs.guestCommand", "runs.ask"]) {
      expect(CHECKED_WRITES.has(name), name).toBe(true);
      expect(EMPTY_AS_OBJECT.has(name), name).toBe(true);
      expect(ROUTE_REFUSALS.has(name), name).toBe(true);
    }
    // The host leaving reads no body; a follow-up has no route yet.
    expect(CHECKED_WRITES.has("runs.guestHostLeft")).toBe(false);
    expect(CHECKED_WRITES.has("runs.followUp")).toBe(false);
    expect(CHECKED_BODY_LIMITS.get("runs.guestCommand")).toBe(MAX_EDIT_BODY);
    expect(CHECKED_BODY_LIMITS.get("runs.ask")).toBe(MAX_EDIT_BODY);
  });

  it.each([
    [{ raw: "" }],
    [{}],
    [null],
    [[]],
    ["abc"],
    [7],
    [{ from }],
    [{ command: enqueue }],
    [{ from: { person: "", role: "editor" }, command: enqueue }],
    [{ from: { person: "Maya\nBea", role: "editor" }, command: enqueue }],
    [{ from: { person: "x".repeat(121), role: "editor" }, command: enqueue }],
    [{ from: { person: "Maya", role: "owner" }, command: enqueue }],
    [{ from, command: { name: "session.revert", input: {} } }],
    [{ from, command: { name: "runs.enqueue", input: "make it pop" } }],
    [{ from, command: { ...enqueue, agent: "Not An Agent" } }],
  ])("refuses POST /api/guest/command %j as the route does: 400 bad-envelope", async (body) => {
    const reply = await routed(GUEST, body);
    expect(reply.status).toBe(400);
    expect(reply.json).toMatchObject({ ok: false, code: "bad-envelope", reason: "invalid-request" });
    expect(String(reply.json.error)).toMatch(/^Not a guest command: /);
    expect(reply).toEqual(await own(GUEST, body));
  });

  it("never quotes a sent value back in a guest refusal (#1572)", async () => {
    const secret = ["Sent", "Value", "Q7"].join("-");
    for (const body of [
      { from: { person: secret, role: "owner" }, command: enqueue },
      { from, command: { name: secret, input: {} } },
      { from, command: { ...enqueue, agent: secret } },
    ]) {
      const reply = await routed(GUEST, body);
      expect(reply.status).toBe(400);
      expect(JSON.stringify(reply.json)).not.toContain(secret);
    }
  });

  it.each([
    [{ raw: "" }],
    [{}],
    [{ text: "   " }],
    [{ text: 7 }],
    [{ text: "x".repeat(1001) }],
    [{ text: "Which tab?", quickAnswers: "Every tab" }],
    [{ text: "Which tab?", quickAnswers: [1, 2] }],
    [{ text: "Which tab?", target: 7 }],
    [{ text: "Which tab?", runId: "../x" }],
    [[]],
  ])("refuses POST /api/runs/ask %j in the route's words", async (body) => {
    const reply = await routed(ASK, body);
    expect(reply.status).toBe(400);
    expect(reply.json).toMatchObject({ ok: false, reason: "invalid-request" });
    expect(String(reply.json.error)).not.toMatch(/invalid request/);
    expect(reply).toEqual(await own(ASK, body));
  });

  it("refuses a /api/runs/ask body that is not an object as the route does", async () => {
    for (const body of [null, "abc", 7, false]) {
      const reply = await routed(ASK, body);
      expect(reply, JSON.stringify(body)).toEqual({ status: 400, json: { ok: false, error: RUN_BODY_NOT_OBJECT, reason: "invalid-request" } });
      expect(reply).toEqual(await own(ASK, body));
    }
  });

  it("leaves a body that is not JSON to the route", async () => {
    for (const path of [GUEST, ASK]) {
      const reply = await routed(path, { raw: "{nope" });
      expect(reply.status, path).toBe(400);
      expect(String(reply.json.error)).toMatch(/^Body must be JSON/);
      expect(reply).toEqual(await own(path, { raw: "{nope" }));
    }
  });

  it("hands a valid body on: the handler reads the stashed copy and answers it as before", async () => {
    // No run is going, so the question has nobody to go to: the route's 409, at once.
    const asked = { text: "Which tab?", quickAnswers: ["Every tab", " "] };
    expect(await routed(ASK, asked)).toEqual({ status: 409, json: { ok: false, error: "No Inspa run is going to ask for.", reason: "no-run" } });
    // A reviewer's run is a valid envelope that admission refuses: the route's 403, not the check's 400.
    const reviewer = { from: { person: "Rae", role: "reviewer" }, command: enqueue };
    const reply = await routed(GUEST, reviewer);
    expect(reply.status).toBe(403);
    expect(reply.json).toMatchObject({ ok: false, code: "reviewer" });
    expect(reply).toEqual(await own(GUEST, reviewer));
  });

  it("reads a guest envelope over the check's usual cap up to the route's own limit", async () => {
    // An /api/edit body with reference images can be well over 1 MiB; the route takes it up to MAX_EDIT_BODY.
    const big = {
      from: { person: "Rae", role: "reviewer" },
      command: { ...enqueue, input: { ...enqueue.input, note: "x".repeat(MAX_CHECKED_BODY + 512 * 1024) } },
    };
    const reply = await routed(GUEST, big);
    expect(String(reply.json.error ?? "")).not.toMatch(/too large/);
    expect(reply.status).toBe(403);
    expect(reply).toEqual(await own(GUEST, big));
    // A run's question is read up to the same limit: nobody to ask, so the route's 409.
    const long = { text: "Which tab?", target: "x".repeat(MAX_CHECKED_BODY + 512 * 1024) };
    const asked = await routed(ASK, long);
    expect(asked).toEqual({ status: 409, json: { ok: false, error: "No Inspa run is going to ask for.", reason: "no-run" } });
    expect(asked).toEqual(await own(ASK, long));
    // Past the route's limit it is still the route's own "too large".
    const huge = { raw: "x".repeat(MAX_EDIT_BODY + 1) };
    const over = await routed(GUEST, huge);
    expect(over).toEqual({ status: 400, json: { ok: false, code: "bad-envelope", error: "Request body is too large", reason: "invalid-request" } });
  });
});
