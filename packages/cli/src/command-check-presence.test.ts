/**
 * The presence and share writes (#12): `PUT /api/selection` (presence.select), `POST /api/presence` (presence.update)
 * and `POST /api/share/snapshot` (share.snapshot.publish), through the real server. A body the schema refuses is the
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
import { CHECKED_WRITES, EMPTY_AS_OBJECT } from "./command-check.js";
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

type SelectionAnswer = { selection: { src: string } | null; stale?: { at: string } };
const selection = async () => (await (await fetch(new URL("/api/selection", server.url))).json()) as SelectionAnswer;
/** The location the server keeps: answered, or named as no longer holding (this project has no src/App.tsx). */
const kept = (a: SelectionAnswer) => a.selection?.src ?? a.stale?.at;

it("checks the three writes, and reads an empty presence update as {} as its route does", () => {
  for (const name of ["presence.select", "presence.update", "share.snapshot.publish"]) expect(CHECKED_WRITES.has(name), name).toBe(true);
  expect(EMPTY_AS_OBJECT.has("presence.update")).toBe(true);
  expect(EMPTY_AS_OBJECT.has("presence.select")).toBe(false);
  expect(EMPTY_AS_OBJECT.has("share.snapshot.publish")).toBe(false);
});

describe("PUT /api/selection (presence.select)", () => {
  it("refuses what the handler refused, in the check's words, and keeps the selection", async () => {
    expect((await send("PUT", "/api/selection", JSON.stringify({ src: "src/App.tsx:3" }))).status).toBe(200);
    const refused = [
      { src: "not a location" },
      { src: "a.tsx:1", also: [5] },
      { src: "a.tsx:1", also: ["nowhere"] },
      { src: "a.tsx:1", component: 7 },
      { src: "a.tsx:1", page: "x".repeat(2049) },
      { src: "a.tsx:1", revs: { "a.tsx": "not-a-hash" } },
      { src: "a.tsx:1", revs: Object.fromEntries(Array.from({ length: 103 }, (_, i) => [`f${i}.tsx`, "0123456789abcdef"])) },
      [],
      "a.tsx:1",
    ];
    for (const body of refused) expectRefused(await send("PUT", "/api/selection", JSON.stringify(body)), "presence.select");
    expect(kept(await selection())).toBe("src/App.tsx:3");
  });

  it("passes a selection with its tokens, revs and blank optionals on to the handler, and null clears it", async () => {
    const token = "#0123456789abcdef.fedcba9876543210";
    const body = {
      src: ` src/Card.tsx:4:5${token} `,
      component: "",
      usage: null,
      also: [`src/Card.tsx:9:3${token}`],
      page: "/invoices",
      revs: { "src/Card.tsx": "0123456789abcdef" },
    };
    const r = await send("PUT", "/api/selection", JSON.stringify(body));
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, selection: { src: "src/Card.tsx:4:5", also: ["src/Card.tsx:9:3"], page: "/invoices" } });
    expect((await send("PUT", "/api/selection", "null")).json).toEqual({ ok: true, selection: null });
    expect(kept(await selection())).toBeUndefined();
  });

  it("leaves the handler's own words for a body that is not JSON or empty, and the POST alias unchecked", async () => {
    for (const body of ["{ nope", ""]) {
      const r = await send("PUT", "/api/selection", body);
      expect(r.status).toBe(400);
      expect(r.json).toEqual({ ok: false, error: "Body is not valid JSON." });
    }
    const alias = await send("POST", "/api/selection", JSON.stringify({ src: "not a location" }));
    expect(alias.status).toBe(400);
    expect(alias.json.reason).toBeUndefined();
    expect(String(alias.json.error)).toMatch(/^"src" must be a data-inspa-src value/);
  });

  it("still answers a body over the handler's 64 KiB (but under the check's cap) with the handler's 413", async () => {
    const r = await send("PUT", "/api/selection", JSON.stringify({ src: "a.tsx:1", note: "x".repeat(70 * 1024) }));
    expect(r.status).toBe(413);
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
