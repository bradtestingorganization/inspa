/**
 * Starting a session from an issue (#12 item 1), through the real server: `POST /api/tickets/start` bodies are checked
 * by the router. A body the schema refuses is the check's 400 invalid-request, and nothing is remembered; a body it
 * passes reaches the handler (which reads the stashed copy) and is remembered as before; an empty body is judged as
 * `{}`, as the handler reads it; and the route's own limit still applies under the check's cap.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECKED_WRITES, EMPTY_AS_OBJECT } from "./command-check.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const START = "/api/tickets/start";
let dir: string;
let server: InspaServer;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-checked-tickets-"));
  writeFileSync(join(dir, "tokens.css"), ":root { --brand: #123456; }\n");
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://127.0.0.1:9/", port: 0, projectRoot: dir, edit: { root: dir } });
});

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

const ticketsFile = () => join(dir, ".inspa", "tickets.json");

function expectRefused(r: { status: number; json: Record<string, unknown> }) {
  expect(r.status).toBe(400);
  expect(r.json).toMatchObject({ ok: false, reason: "invalid-request" });
  expect(String(r.json.error)).toMatch(/^handoff\.startFromTicket: invalid request: /);
}

describe("start-from-issue bodies are checked by the router (#12)", () => {
  it("is on the checked writes, and reads an empty body as {}", () => {
    expect(CHECKED_WRITES.has("handoff.startFromTicket")).toBe(true);
    expect(EMPTY_AS_OBJECT.has("handoff.startFromTicket")).toBe(true);
  });

  it("leaves filing a ticket, recipes and drafts-location to their routes", () => {
    for (const name of ["handoff.fileTicket", "project.saveRecipe", "project.saveDraftsLocation"]) expect(CHECKED_WRITES.has(name), name).toBe(false);
  });

  it.each([
    [{ number: 0, session: "s-abc" }],
    [{ number: 1.5, session: "s-abc" }],
    [{ number: "12", session: "s-abc" }],
    [{ number: 12, session: "S A" }],
    [{ number: 12 }],
    [{ number: 12, session: null }],
    [{ number: 12, session: "s-abc", title: null }],
    [{ number: 12, session: "s-abc", url: 5 }],
    [[[]]],
  ])("refuses %j with the check's 400, and remembers nothing", async (body) => {
    expectRefused(await post(START, JSON.stringify(body)));
    expect(existsSync(ticketsFile())).toBe(false);
  });

  it("judges an empty body as {} and refuses it", async () => {
    expectRefused(await post(START, ""));
    expectRefused(await post(START, "  \n"));
  });

  it("never quotes the sent value back (#1572)", async () => {
    const sent = ["Sentinel", "Session", "Q7"].join(" ");
    const r = await post(START, JSON.stringify({ number: 12, session: sent }));
    expectRefused(r);
    expect(String(r.json.error)).not.toContain(sent);
  });

  it("leaves a body that is not JSON to the handler's own words", async () => {
    const r = await post(START, "{not json");
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ ok: false, reason: "invalid-request", error: "Body must be a JSON object" });
  });

  it("an over-limit body the schema passes is still the route's 413", async () => {
    const r = await post(START, JSON.stringify({ number: 12, session: "s-abc", title: "x".repeat(300_000) }));
    expect(r.status).toBe(413);
    expect(r.json).toMatchObject({ ok: false, reason: "invalid-request", error: "Request body too large" });
    expect(existsSync(ticketsFile())).toBe(false);
  });

  it("a body the schema passes reaches the handler and is remembered", async () => {
    const r = await post(START, JSON.stringify({ number: 12, title: "Rows too tall", url: "", session: "s-abc" }));
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    expect(r.json.tickets).toEqual([expect.objectContaining({ number: 12, title: "Rows too tall", session: "s-abc", started: true })]);
  });
});
