/**
 * The live-frame lease and Make it real for an explore draft through the real server (#12): their bodies are now
 * checked by the router. A body the schema refuses is the check's 400, named after the command and never quoting
 * what was sent; a body it passes reaches the handler as the stashed copy (a handler still reading the stream would
 * wait for ever); and the handlers' own limits and replies are unchanged.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECKED_WRITES } from "./command-check.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(
  new URL("../test/fixtures/fake-ui/", import.meta.url),
);
let dir: string;
let server: InspaServer;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-checked-frames-"));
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

function post(
  path: string,
  body: string,
): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((ok, fail) => {
    const headers = {
      host: `127.0.0.1:${server.port}`,
      "content-type": "application/json",
      "x-inspa-token": server.token,
    };
    const req = request(
      { host: "127.0.0.1", port: server.port, method: "POST", path, headers },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (text += c));
        res.on("end", () =>
          ok({
            status: res.statusCode ?? 0,
            json: JSON.parse(text) as Record<string, unknown>,
          }),
        );
      },
    );
    req.on("error", fail);
    req.end(body);
  });
}

/** Built at run time so no literal in the source looks like something sent. */
const marker = ["never", "echoed", String(Date.now())].join("-");

describe("live-frame lease and explore Make it real bodies are checked by the router (#12)", () => {
  it("are on the checked writes", () => {
    for (const name of [
      "frames.live.acquire",
      "frames.live.renew",
      "frames.live.release",
      "canvas.makeExploreDraftReal",
    ]) {
      expect(CHECKED_WRITES.has(name)).toBe(true);
    }
  });

  it.each([
    [
      "frames.live.acquire",
      "/api/frames/live/acquire",
      { frameId: `${marker} /x` },
    ],
    ["frames.live.acquire", "/api/frames/live/acquire", { holder: marker }],
    ["frames.live.renew", "/api/frames/live/renew", { leaseId: 5 }],
    ["frames.live.release", "/api/frames/live/release", {}],
    [
      "canvas.makeExploreDraftReal",
      "/api/explore-drafts/plans-b/make-real",
      { to: marker },
    ],
    [
      "canvas.makeExploreDraftReal",
      "/api/explore-drafts/plans-b/make-real",
      { to: "route", take: marker },
    ],
  ])(
    "a body %s's schema refuses is the check's 400 invalid-request, without the sent value",
    async (name, path, body) => {
      const r = await post(path, JSON.stringify(body));
      expect(r.status).toBe(400);
      expect(r.json).toMatchObject({ ok: false, reason: "invalid-request" });
      expect(String(r.json.error)).toMatch(
        new RegExp(`^${name.replace(/\./g, "\\.")}: invalid request: `),
      );
      expect(JSON.stringify(r.json)).not.toContain(marker);
    },
  );

  it("a valid lease body reaches the handler: acquire, renew and release answer as before", async () => {
    const got = await post(
      "/api/frames/live/acquire",
      JSON.stringify({ frameId: "f1" }),
    );
    expect(got.status).toBe(200);
    const lease = got.json.lease as { leaseId: string; frameId: string };
    expect(lease.frameId).toBe("f1");
    const renewed = await post(
      "/api/frames/live/renew",
      JSON.stringify({ leaseId: lease.leaseId }),
    );
    expect(renewed.status).toBe(200);
    expect(renewed.json).toMatchObject({
      ok: true,
      lease: { leaseId: lease.leaseId },
    });
    const released = await post(
      "/api/frames/live/release",
      JSON.stringify({ leaseId: lease.leaseId }),
    );
    expect(released).toEqual({
      status: 200,
      json: { ok: true, released: true },
    });
    // The handler's own 409 still answers a lease that has ended.
    const again = await post(
      "/api/frames/live/renew",
      JSON.stringify({ leaseId: lease.leaseId }),
    );
    expect(again.status).toBe(409);
    expect(again.json).toMatchObject({ ok: false, reason: "expired" });
  });

  it("the lease route's own 4,000-byte limit still applies to the stashed body", async () => {
    const r = await post(
      "/api/frames/live/acquire",
      JSON.stringify({ frameId: "f2", pad: "x".repeat(5_000) }),
    );
    expect(r.status).toBe(413);
    expect(r.json).toMatchObject({ ok: false, reason: "invalid-request" });
  });

  it("an empty or not-JSON lease body is still the handler's to answer", async () => {
    const empty = await post("/api/frames/live/acquire", "");
    expect(empty.status).toBe(400);
    expect(String(empty.json.error)).not.toMatch(/invalid request:/);
    const bad = await post("/api/frames/live/release", "{nope");
    expect(bad.status).toBe(400);
    expect(String(bad.json.error)).not.toMatch(/invalid request:/);
  });

  it.each([
    ["{}", JSON.stringify({})],
    ["an empty body", ""],
    ["a route target", JSON.stringify({ to: "route", take: "B" })],
  ])(
    "Make it real with %s passes the check and reaches the handler",
    async (_label, body) => {
      // No explore draft of that name here: the handler's own refusal answers, not the check's.
      const r = await post("/api/explore-drafts/plans-b/make-real", body);
      expect(r.json.ok).toBe(false);
      expect(String(r.json.error)).not.toMatch(
        /^canvas\.makeExploreDraftReal: invalid request/,
      );
      expect(r.status).not.toBe(400);
    },
  );
});
