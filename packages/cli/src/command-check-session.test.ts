/**
 * The design session's history actions and notes writes (#12 item 1), through the real server: their bodies are
 * checked by the router. A body the schema refuses is the check's 400 invalid-request and changes nothing; a body it
 * passes reaches session-state.ts (which reads the stashed copy through http.ts `readBody`) and is answered as before;
 * an empty body is judged as `{}`, as the handler reads it; and the handler's own 64 KiB limit and JSON words still
 * apply under the check's cap.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECKED_WRITES, EMPTY_AS_OBJECT } from "./command-check.js";
import { startInspaServer, type InspaServer } from "./server.js";
import { createSessionState } from "./session-state.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
let dir: string;
let server: InspaServer;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-checked-session-"));
  writeFileSync(join(dir, "tokens.css"), ":root { --brand: #123456; }\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  git("init", "-q");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
  // Mounted as the daemon (index.ts) mounts it: the session state serves `/api/session/*` through `api`.
  const session = createSessionState(dir, { resume: false });
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://127.0.0.1:9/",
    port: 0,
    projectRoot: dir,
    edit: { root: dir, session },
    api: async (req, res) => session.handle(req, res),
  });
}, 30_000);

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

function post(path: string, body: string): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((ok, fail) => {
    const headers = { host: `127.0.0.1:${server.port}`, "content-type": "application/json", "x-inspa-token": server.token };
    const req = request({ host: "127.0.0.1", port: server.port, method: "POST", path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, json: JSON.parse(text) as Record<string, unknown> }));
    });
    req.on("error", fail);
    req.end(body);
  });
}

function expectRefused(r: { status: number; json: Record<string, unknown> }, name: string) {
  expect(r.status).toBe(400);
  expect(r.json).toMatchObject({ ok: false, reason: "invalid-request" });
  expect(String(r.json.error)).toMatch(new RegExp(`^${name.replace(".", "\\.")}: invalid request: `));
}

const SESSION = [
  "session.undo",
  "session.redo",
  "session.goto",
  "session.drop",
  "session.revert",
  "session.new",
  "session.rename",
  "session.fork",
  "session.switch",
  "session.checkpoint",
  "session.discard",
  "session.star",
  "session.addNote",
  "session.updateNote",
  "session.deleteNote",
  "session.syncNotes",
];

describe("session writes are checked by the router (#12)", () => {
  it("are on the checked writes, and read an empty body as {}", () => {
    for (const name of SESSION) {
      expect(CHECKED_WRITES.has(name), name).toBe(true);
      expect(EMPTY_AS_OBJECT.has(name), name).toBe(true);
    }
  });

  it.each([
    ["session.undo", "/api/session/undo", [1]],
    ["session.redo", "/api/session/redo", null],
    ["session.goto", "/api/session/goto", {}],
    ["session.goto", "/api/session/goto", { n: "1" }],
    ["session.goto", "/api/session/goto", { n: -1 }],
    ["session.drop", "/api/session/drop", { n: 0 }],
    ["session.revert", "/api/session/revert", { steps: [] }],
    ["session.revert", "/api/session/revert", { n: 1.5 }],
    ["session.new", "/api/session/new", { name: 5 }],
    ["session.rename", "/api/session/rename", { name: "  " }],
    ["session.fork", "/api/session/fork", { n: -2 }],
    ["session.switch", "/api/session/switch", { id: "" }],
    ["session.checkpoint", "/api/session/checkpoint", { prompt: "no summary" }],
    ["session.checkpoint", "/api/session/checkpoint", { summary: "ok", agent: 12 }],
    ["session.discard", "/api/session/discard", {}],
    ["session.star", "/api/session/star", { n: 1 }],
    ["session.star", "/api/session/star", { n: 1, reason: " " }],
    ["session.addNote", "/api/session/notes", { src: "src/App.tsx:1:1", text: "" }],
    ["session.updateNote", "/api/session/notes/update", { id: "x", resolved: "yes" }],
    ["session.deleteNote", "/api/session/notes/delete", { id: 3 }],
    ["session.syncNotes", "/api/session/notes/sync", { present: "src/App.tsx:1:1" }],
  ])("%s refuses %j with the check's 400", async (name, path, body) => {
    expectRefused(await post(path, JSON.stringify(body)), name);
  });

  it("hands a passing body to the handler: an empty or {} undo is its own 409 nothing-to-undo", async () => {
    for (const body of ["", "  ", "{}"]) {
      const r = await post("/api/session/undo", body);
      expect(r.status, JSON.stringify(body)).toBe(409);
      expect(r.json).toMatchObject({ ok: false, reason: "nothing-to-undo" });
    }
  });

  it("refuses an empty notes add as {} (no src, no text), and saves a valid one", async () => {
    expectRefused(await post("/api/session/notes", ""), "session.addNote");
    const added = await post("/api/session/notes", JSON.stringify({ src: "src/App.tsx:1:1", text: "kept short on purpose", author: "Ana" }));
    expect(added.status).toBe(200);
    expect(added.json).toMatchObject({ ok: true, note: { text: "kept short on purpose" } });
    const id = (added.json.note as { id: string }).id;
    const deleted = await post("/api/session/notes/delete", JSON.stringify({ id }));
    expect(deleted.status).toBe(200);
    expect(deleted.json).toMatchObject({ ok: true, notes: [] });
  });

  it("keeps the handler's own words for a range the schema can't know", async () => {
    const r = await post("/api/session/goto", JSON.stringify({ n: 7 }));
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ ok: false, reason: "invalid-request" });
    expect(String(r.json.error)).toMatch(/^Pick a step number n/);
  });

  it("keeps the handler's 64 KiB limit and its JSON words under the check", async () => {
    const big = await post("/api/session/rename", JSON.stringify({ name: "x".repeat(70 * 1024) }));
    expect(big.status).toBe(400);
    expect(big.json).toMatchObject({ ok: false, reason: "invalid-request", error: "Request body too large" });
    const huge = await post("/api/session/rename", JSON.stringify({ name: "x".repeat(1100 * 1024) }));
    expect(huge.status).toBe(400);
    expect(huge.json).toMatchObject({ ok: false, reason: "invalid-request", error: "Request body too large" });
    const bad = await post("/api/session/rename", "{");
    expect(bad.status).toBe(400);
    expect(bad.json).toMatchObject({ ok: false, reason: "invalid-request", error: "Send a JSON object" });
  });
});
