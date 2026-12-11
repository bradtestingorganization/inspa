/**
 * Add font's write is checked by the router's command check (#12, the over-cap item): its body is read up to the
 * route's own limit (CHECKED_BODY_LIMITS, a 5 MB font file in base64), so a font over the check's usual 1 MiB still
 * reaches the route, and a body the route refuses is refused in the route's words (ADD_FONT_REFUSALS, core's
 * `parseAddFont`, the reader the route uses). Every reply is compared with the bare route's, with nothing in front.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECKED_BODY_LIMITS, CHECKED_WRITES, EMPTY_AS_OBJECT, MAX_CHECKED_BODY, ROUTE_REFUSALS } from "./command-check.js";
import { createAssetsApi } from "./edit-routes/assets.js";
import { ADD_FONT_BODY_MAX } from "./edit-routes/font-body.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const PATH = "/api/fonts";

let root: string;
let server: InspaServer;
let bare: Server;
let barePort: number;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "inspa-checked-fonts-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  // No CSS tokens file: a body the route takes ends in core's 422 `font-refused`, so no reply changes the project.
  writeFileSync(join(root, "README.md"), "hi\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://127.0.0.1:9/",
    port: 0,
    projectRoot: root,
    edit: { root },
  });
  // The same route with nothing in front: what it answers on its own.
  const handle = createAssetsApi({ root });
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

function send(port: number, body: string): Promise<Reply> {
  return new Promise((ok, fail) => {
    const headers = {
      host: `127.0.0.1:${port}`,
      "content-type": "application/json",
      "x-inspa-token": server.token,
    };
    const req = request({ host: "127.0.0.1", port, method: "POST", path: PATH, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => {
        try {
          ok({
            status: res.statusCode ?? 0,
            json: JSON.parse(text) as Record<string, unknown>,
          });
        } catch {
          fail(new Error(`${res.statusCode}: not JSON: ${text.slice(0, 200)}`));
        }
      });
    });
    req.on("error", fail);
    req.end(body);
  });
}

/** Send `body` as JSON; `{ raw }` sends that text as it is. */
const text = (body: unknown) => (body && typeof body === "object" && "raw" in body ? String(body.raw) : JSON.stringify(body));
const routed = (body: unknown) => send(server.port, text(body));
const own = (body: unknown) => send(barePort, text(body));

const NAME = "Give the font a name (letters, digits and spaces, up to 60 characters)";
const SOURCE = 'source must be "google" or "local"';
const FILE = "The font file must be a .woff2, .woff, .ttf or .otf";
const BASE64 = "data must be base64";

describe("Add font is checked by the router, at the route's own limit and in its words (#12)", () => {
  it("lists the write as checked, read up to the route's limit, with the route's refusal; an empty body is not {}", () => {
    expect(CHECKED_WRITES.has("tokens.addFont")).toBe(true);
    expect(EMPTY_AS_OBJECT.has("tokens.addFont")).toBe(false);
    expect(ROUTE_REFUSALS.has("tokens.addFont")).toBe(true);
    expect(CHECKED_BODY_LIMITS.get("tokens.addFont")).toBe(ADD_FONT_BODY_MAX);
    expect(ADD_FONT_BODY_MAX).toBeGreaterThan(MAX_CHECKED_BODY);
  });

  it.each([
    [{}, NAME],
    [{ source: "google" }, NAME],
    [{ source: "google", family: "   " }, NAME],
    [{ source: "google", family: 7 }, NAME],
    [{ source: "google", family: "<script>" }, NAME],
    [{ family: "Inter" }, SOURCE],
    [{ source: "cloud", family: "Inter" }, SOURCE],
    [{ source: "local", family: "Mine" }, FILE],
    [{ source: "local", family: "Mine", mediaType: "image/png", data: "eA==" }, FILE],
    [{ source: "local", family: "Mine", mediaType: "font/woff2" }, BASE64],
    [{ source: "local", family: "Mine", mediaType: "font/woff2", data: "" }, BASE64],
    [
      {
        source: "local",
        family: "Mine",
        mediaType: "font/woff2",
        data: "not base64!",
      },
      BASE64,
    ],
    [[], NAME],
    [null, NAME],
    [7, NAME],
  ])("refuses %j as the route does: 400 with its sentence", async (body, error) => {
    const reply = await routed(body);
    expect(reply).toEqual({
      status: 400,
      json: { ok: false, error, reason: "invalid-request" },
    });
    expect(reply).toEqual(await own(body));
  });

  it("leaves what the schema refuses but the route takes to the route and core", async () => {
    for (const body of [
      // An unknown category core drops; with no tokens file, core's 422 says so.
      { source: "google", family: "Inter", category: "fancy" },
      // A route the route drops.
      { source: "google", family: "Inter", route: "//evil" },
    ]) {
      const reply = await routed(body);
      expect(reply.status, JSON.stringify(body)).toBe(422);
      expect(String(reply.json.error)).not.toMatch(/invalid request:/);
      expect(reply).toEqual(await own(body));
    }
  });

  it("leaves an empty body and one that is not JSON to the route", async () => {
    for (const raw of ["", "   ", "{nope"]) {
      const reply = await routed({ raw });
      expect(reply.status, raw).toBe(400);
      expect(reply).toEqual(await own({ raw }));
    }
  });

  it("reads a font well over the check's usual 1 MiB up to the route's own limit", async () => {
    const data = Buffer.alloc(3 * 1024 * 1024, 7).toString("base64");
    const body = {
      source: "local",
      family: "Big Font",
      mediaType: "font/woff2",
      data,
    };
    expect(text(body).length).toBeGreaterThan(MAX_CHECKED_BODY);
    expect(text(body).length).toBeLessThan(ADD_FONT_BODY_MAX);
    const reply = await routed(body);
    expect(reply.status).not.toBe(413);
    expect(reply).toEqual(await own(body));
    // Over the route's limit: its own too-large refusal (edit-routes/shared.ts `readBody`). The bare route destroys
    // the request once it is over, so the reply is compared with its words rather than a second request.
    const over = await routed({ raw: " ".repeat(ADD_FONT_BODY_MAX + 1) });
    expect(over).toEqual({
      status: 400,
      json: {
        ok: false,
        error: "Request body is too large",
        reason: "invalid-request",
      },
    });
  });
});
