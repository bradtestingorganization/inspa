/**
 * The presence and share writes (#12): `POST /api/presence` (presence.update), `PUT /api/selection` (presence.select,
 * refused in its route's words) and `POST /api/share/snapshot` (share.snapshot.publish), through the real server. A body the schema refuses is the
 * check's 400 invalid-request and never reaches the handler; a body it passes reaches the handler (which reads the
 * stashed copy through http.ts `readJsonBody`) and is answered as before; the handler's own byte limit and JSON words
 * still apply under the check's cap.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { publishSnapshot, type PublishSnapshotOptions } from "@inspa/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECKED_WRITES, EMPTY_AS_OBJECT, ROUTE_REFUSALS } from "./command-check.js";
import { BAD_JSON_MESSAGE } from "./http.js";
import { startInspaServer, type InspaServer } from "./server.js";
import { createShareSnapshotApi } from "./share-snapshot-api.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
let dir: string;
let configDir: string;
let server: InspaServer;
const published: PublishSnapshotOptions[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-checked-presence-"));
  configDir = mkdtempSync(join(tmpdir(), "inspa-checked-presence-config-"));
  // Mounted as the daemon (index.ts) mounts it: the share routes are served through `api`. GitHub is never asked:
  // only unacknowledged publishes reach core, which answers them before it looks anything up.
  const share = createShareSnapshotApi({
    root: dir,
    env: { INSPA_CONFIG_DIR: configDir },
    token: () => null,
    remoteUrl: async () => null,
    publish: (o) => (published.push(o), publishSnapshot(o)),
  });
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://127.0.0.1:9/", port: 0, projectRoot: dir, api: share });
});

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(configDir, { recursive: true, force: true });
});

function send(method: string, path: string, body: string): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((ok, fail) => {
    const headers = { host: `127.0.0.1:${server.port}`, "content-type": "application/json", "x-inspa-token": server.token };
    const req = request({ host: "127.0.0.1", port: server.port, method, path, headers }, (res) => {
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
  expect(String(r.json.error)).toMatch(new RegExp(`^${name.replace(/\./g, "\\.")}: invalid request: `));
}

it("checks the presence update and the snapshot publish, and reads an empty presence update as {} as its route does", () => {
  for (const name of ["presence.update", "share.snapshot.publish"]) expect(CHECKED_WRITES.has(name), name).toBe(true);
  expect(EMPTY_AS_OBJECT.has("presence.update")).toBe(true);
  expect(EMPTY_AS_OBJECT.has("share.snapshot.publish")).toBe(false);
});

describe("PUT /api/selection (presence.select)", () => {
  // Its schema's `revs` is a record keyed by the file names sent, and the check's own words would name the key
  // (#1572), so a refused body gets the route's own fixed sentence through ROUTE_REFUSALS.
  it("is checked, refusing in the route's words, and its empty body stays the route's JSON refusal", () => {
    expect(CHECKED_WRITES.has("presence.select")).toBe(true);
    expect(ROUTE_REFUSALS.has("presence.select")).toBe(true);
    expect(EMPTY_AS_OBJECT.has("presence.select")).toBe(false);
  });

  it("refuses a bad revs in the route's one sentence, never a sent file name", async () => {
    const bad = [{ "secret-file-name.tsx": "nope" }, { ["secret-file-name".repeat(200)]: "0123456789abcdef" }, ["secret-file-name"], "secret-file-name"];
    bad.push(Object.fromEntries(Array.from({ length: 103 }, (_, i) => [`secret-file-name-${i}.tsx`, "0123456789abcdef"])));
    for (const revs of bad) {
      const r = await send("PUT", "/api/selection", JSON.stringify({ src: "a.tsx:1", revs }));
      expect(r.status).toBe(400);
      expect(r.json).toEqual({ ok: false, error: '"revs" must be an object of file → hash.' });
    }
  });

  it("refuses every other body the schema refuses with the same 400 and words as before the check", async () => {
    const refused: Array<[unknown, string]> = [
      [[], "Body must be a selection object or null."],
      [7, "Body must be a selection object or null."],
      [{}, '"src" must be a data-inspa-src value like "src/App.tsx:12:5".'],
      [{ src: "no-line-number" }, '"src" must be a data-inspa-src value like "src/App.tsx:12:5".'],
      [{ src: "a.tsx:1", also: ["nope"] }, '"also" must be a list of data-inspa-src values.'],
      [{ src: "a.tsx:1", also: "a.tsx:2" }, '"also" must be a list of data-inspa-src values.'],
      [{ src: "a.tsx:1", component: 7 }, '"component" must be a string.'],
      [{ src: "a.tsx:1", page: "x".repeat(2049) }, '"page" is too long.'],
    ];
    for (const [body, error] of refused) {
      const r = await send("PUT", "/api/selection", JSON.stringify(body));
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.json).toEqual({ ok: false, error });
    }
  });

  it("passes a good selection, and null, on to the route, which shares it as before", async () => {
    const good = {
      src: " src/A.tsx:12:5 ",
      component: "Card",
      usage: "",
      also: ["src/B.tsx:3"],
      page: "/invoices",
      revs: { "src/A.tsx": "0123456789abcdef" },
    };
    const r = await send("PUT", "/api/selection", JSON.stringify(good));
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, selection: { src: "src/A.tsx:12:5", component: "Card", also: ["src/B.tsx:3"], page: "/invoices" } });
    const cleared = await send("PUT", "/api/selection", "null");
    expect(cleared.status).toBe(200);
    expect(cleared.json).toEqual({ ok: true, selection: null });
  });

  it("leaves an empty or non-JSON body to the route's own JSON words", async () => {
    for (const body of ["", "{ nope"]) {
      const r = await send("PUT", "/api/selection", body);
      expect(r.status).toBe(400);
      expect(r.json).toEqual({ ok: false, error: "Body is not valid JSON." });
    }
  });

  it("still applies the route's 64 KiB limit to a good body; a refused one over it is now the route's 400", async () => {
    const big = await send("PUT", "/api/selection", JSON.stringify({ src: "a.tsx:1", also: Array.from({ length: 6000 }, () => "src/A.tsx:1") }));
    expect(big.status).toBe(413);
    expect(big.json).toEqual({ ok: false, error: "Request body is too large" });
    const refused = await send("PUT", "/api/selection", JSON.stringify({ src: "a.tsx:1", page: "x".repeat(70_000) }));
    expect(refused.status).toBe(400);
    expect(refused.json).toEqual({ ok: false, error: '"page" is too long.' });
  });
});

describe("POST /api/presence (presence.update)", () => {
  it("refuses a malformed cursor, view or focus, and a body without a relay, in the check's words", async () => {
    const refused = [
      "",
      "{}",
      "null",
      JSON.stringify({ relay: "" }),
      JSON.stringify({ relay: 7 }),
      JSON.stringify({ relay: "r1", cursor: { x: "left", y: 0 } }),
      JSON.stringify({ relay: "r1", view: { url: "//evil.example/page" } }),
      JSON.stringify({ relay: "r1", focus: { src: "", label: "Card" } }),
      JSON.stringify({ relay: "r1", focus: { src: "src/A.tsx:1", label: "x".repeat(121) } }),
    ];
    for (const body of refused) expectRefused(await send("POST", "/api/presence", body), "presence.update");
  });

  it("passes a well-formed update on to the relay, which answers an unknown relay 410 as before", async () => {
    const ok = [
      { relay: "gone", cursor: { x: 0.25, y: 0.5 } },
      { relay: "gone", cursor: null, view: { url: "/invoices" }, focus: { src: "src/A.tsx:1:2", label: "<Card>" } },
      { relay: "gone", view: null, focus: null },
    ];
    for (const body of ok) {
      const r = await send("POST", "/api/presence", JSON.stringify(body));
      expect(r.status).toBe(410);
      expect(r.json).toEqual({ error: "Not in the room any more; reconnect." });
    }
  });

  it("still applies the route's 20,000-byte limit to the stashed body", async () => {
    const r = await send("POST", "/api/presence", JSON.stringify({ relay: "x".repeat(25_000) }));
    expect(r.status).toBe(400);
    expect(r.json).toEqual({ error: "bad request" });
  });
});

describe("POST /api/share/snapshot (share.snapshot.publish)", () => {
  it("refuses a body the schema refuses in the check's words, without quoting it, and publishes nothing", async () => {
    const bodies = [
      { title: "Ledgerly", frames: [{ name: "x", route: "//evil.test/secret-route-name" }] },
      { title: "Ledgerly", frames: [] },
      { frames: [{ name: "Invoices", route: "/invoices" }] },
    ];
    for (const body of bodies) {
      const r = await send("POST", "/api/share/snapshot", JSON.stringify(body));
      expectRefused(r, "share.snapshot.publish");
      expect(JSON.stringify(r.json)).not.toContain("secret-route-name");
    }
    expect(published).toEqual([]);
  });

  it("passes a good body on to the handler, which answers it as before", async () => {
    const r = await send("POST", "/api/share/snapshot", JSON.stringify({ title: "Ledgerly", frames: [{ name: "Invoices", route: "/invoices" }] }));
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: false, reason: "public-unacknowledged" });
    expect(published).toHaveLength(1);
  });

  it("leaves the handler's own words for a body that is not JSON", async () => {
    const r = await send("POST", "/api/share/snapshot", "{ nope");
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ ok: false, reason: "invalid-request", error: BAD_JSON_MESSAGE });
  });
});
