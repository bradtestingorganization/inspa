/**
 * An explore pick and bringing several explore drafts back, through the real server (#12): their bodies are checked by
 * the router. A body the schema refuses gets the route's own 400 sentence (explore-drafts-api.ts `parsePickRequest`,
 * `parseRestoreRequest`), never quoting a key it was sent (#1572); a body the schema takes reaches the handler as the
 * stashed copy (a handler still reading the stream would wait for ever).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECKED_WRITES, EMPTY_AS_OBJECT, ROUTE_REFUSALS } from "./command-check.js";
import { BadRequest } from "./edit-routes/shared.js";
import { EXPLORE_REFUSALS, parsePickRequest, parseRestoreRequest } from "./explore-drafts-api.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
let dir: string;
let server: InspaServer;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-checked-explore-"));
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://127.0.0.1:9/",
    port: 0,
    projectRoot: dir,
    edit: { root: dir },
    fileWatch: false,
  });
});

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

function post(path: string, body: string): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((ok, fail) => {
    const headers = {
      host: `127.0.0.1:${server.port}`,
      "content-type": "application/json",
      "x-inspa-token": server.token,
    };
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

/** The route's own sentence for a body: what its reader throws. */
function routeSentence(read: () => unknown): string {
  try {
    read();
  } catch (e) {
    if (e instanceof BadRequest) return e.message;
    throw e;
  }
  throw new Error("the route's reader took this body");
}

/** Built at run time so no literal in the source looks like something sent. */
const marker = ["never", "echoed", String(Date.now())].join("-");
const PICK = "/api/explore-drafts/plans-b/pick";
const RESTORE = "/api/explore-drafts/_restore";

describe("an explore pick and restore are checked by the router, in the route's words (#12)", () => {
  it("are checked writes with the route's refusals; only restore reads an empty body as {}", () => {
    for (const name of ["canvas.pickExploreDraft", "canvas.restoreExploreDrafts"]) {
      expect(CHECKED_WRITES.has(name)).toBe(true);
      expect(ROUTE_REFUSALS.get(name)).toBe(EXPLORE_REFUSALS.get(name));
    }
    expect(EMPTY_AS_OBJECT.has("canvas.restoreExploreDrafts")).toBe(true);
    expect(EMPTY_AS_OBJECT.has("canvas.pickExploreDraft")).toBe(false);
  });

  const pickBodies: Array<[string, unknown]> = [
    ["no losers", {}],
    ["losers that are not a list", { losers: marker }],
    ["a loser that is no draft name", { losers: [marker.toUpperCase()] }],
    ["more than 100 losers", { losers: Array.from({ length: 101 }, (_, i) => `d${i}`) }],
    ["a name that is no draft name", { losers: [], name: marker.toUpperCase() }],
    ["a why that is no text", { losers: [], why: 5 }],
    ["a why over 500 characters", { losers: [], why: "x".repeat(501) }],
    ["a by over 200 characters", { losers: [], by: "x".repeat(201) }],
    ["reasons that are a list", { losers: [], reasons: [marker] }],
    ["a draft's reasons that are not a list", { losers: [], reasons: { [marker]: "too busy" } }],
    ["a draft with more than 20 reasons", { losers: [], reasons: { [marker]: Array.from({ length: 21 }, () => "x") } }],
    ["a reason over 300 characters", { losers: [], reasons: { [marker]: ["x".repeat(301)] } }],
    ["a reason that is no text", { losers: [], reasons: { [marker]: [7] } }],
    ["a JSON null", null],
    ["a list", [marker]],
  ];

  it.each(pickBodies)("a pick with %s gets the route's 400 sentence, quoting nothing sent", async (_label, body) => {
    const r = await post(PICK, JSON.stringify(body));
    expect(r).toEqual({
      status: 400,
      json: { ok: false, error: routeSentence(() => parsePickRequest("plans-b", body)), reason: "invalid-request" },
    });
    expect(JSON.stringify(r.json)).not.toContain(marker);
    expect(JSON.stringify(r.json)).not.toContain(marker.toUpperCase());
  });

  const restoreBodies: Array<[string, unknown]> = [
    ["no ids", {}],
    ["no ids at all", { ids: [] }],
    ["ids that are not a list", { ids: marker }],
    ["an id that is no draft name", { ids: [marker.toUpperCase()] }],
    ["more than 100 ids", { ids: Array.from({ length: 101 }, (_, i) => `d${i}`) }],
    ["a JSON null", null],
  ];

  it.each(restoreBodies)("bringing back with %s gets the route's 400 sentence, quoting nothing sent", async (_label, body) => {
    const r = await post(RESTORE, JSON.stringify(body));
    expect(r).toEqual({
      status: 400,
      json: { ok: false, error: routeSentence(() => parseRestoreRequest(body)), reason: "invalid-request" },
    });
    expect(JSON.stringify(r.json)).not.toContain(marker.toUpperCase());
  });

  it("an empty body gets the reply it got before the check: the route's own sentences", async () => {
    expect(await post(PICK, "")).toEqual({
      status: 400,
      json: { ok: false, error: "Body must be a JSON object", reason: "invalid-request" },
    });
    expect(await post(RESTORE, " ")).toEqual({
      status: 400,
      json: { ok: false, error: routeSentence(() => parseRestoreRequest(undefined)), reason: "invalid-request" },
    });
  });

  it("a body that is not JSON is still the route's to answer", async () => {
    for (const path of [PICK, RESTORE]) {
      expect(await post(path, "{nope")).toEqual({ status: 400, json: { ok: false, error: "Body must be JSON", reason: "invalid-request" } });
    }
  });

  it.each([
    ["a pick", PICK, { losers: ["plans-a", "plans-c"], why: "clearest", reasons: { "plans-a": ["too busy"] }, criteria: ["calm"] }],
    ["a pick with only losers", PICK, { losers: [] }],
    ["bringing back", RESTORE, { ids: ["plans-a", "plans-c"] }],
  ])("%s the schema takes reaches the handler as the stashed body", async (_label, path, body) => {
    // This folder has no design open, so the handler's own 422 answers: it read the body and went on to the session.
    const r = await post(path, JSON.stringify(body));
    expect(r.status).toBe(422);
    expect(r.json).toMatchObject({ ok: false, reason: "no-history" });
  });
});
