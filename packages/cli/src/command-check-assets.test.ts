/**
 * Add asset's write (asset drop's "Add to <folder>") is checked by the router's command check (#12, the over-cap item):
 * its body is read up to the route's own limit (CHECKED_BODY_LIMITS, MAX_EDIT_BODY), so a file over the check's usual
 * 1 MiB still reaches the route, and a body the route refuses is refused in the route's words (ADD_ASSET_REFUSALS,
 * core's `parseAssetUpload`, the reader the route uses). Every reply is compared with the bare route's, with nothing in
 * front.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECKED_BODY_LIMITS, CHECKED_WRITES, EMPTY_AS_OBJECT, MAX_CHECKED_BODY, ROUTE_REFUSALS } from "./command-check.js";
import { ADD_ASSET_BODY_MAX } from "./edit-routes/asset-body.js";
import { createAssetsApi } from "./edit-routes/assets.js";
import { MAX_EDIT_BODY } from "./edit-routes/shared.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const PATH = "/api/assets";

let root: string;
let server: InspaServer;
let bare: Server;
let barePort: number;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "inspa-checked-assets-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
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
  // The same route with nothing in front: what it answers on its own. createEditApi does not serve /api/assets;
  // createAssetsApi does (#1210's note).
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
    const headers = { host: `127.0.0.1:${port}`, "content-type": "application/json", "x-inspa-token": server.token };
    const req = request({ host: "127.0.0.1", port, method: "POST", path: PATH, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => {
        try {
          ok({ status: res.statusCode ?? 0, json: JSON.parse(text) as Record<string, unknown> });
        } catch {
          // Reject rather than throw inside 'end', so a non-JSON reply fails the test instead of hanging it.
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

const MEDIA = "Only SVG, PNG, JPEG or WebP files can be added as assets";
const BASE64 = "The asset's data must be base64";
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
/** An SVG core's `prepareAsset` refuses: it would run code when the app shows it. */
const unsafeSvg = (pad = 0) => b64(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script>${" ".repeat(pad)}</svg>`);
const SVG_SCRIPT = "The SVG contains a <script>; remove it and drop it again";

/** The files in the project's assets folder (core's default when none is set: `src/assets`). */
const assetFiles = () => (existsSync(join(root, "src/assets")) ? readdirSync(join(root, "src/assets")).sort() : []);

describe("Add asset is checked by the router, at the route's own limit and in its words (#12)", () => {
  it("lists the write as checked, read up to the route's limit, with the route's refusal; an empty body is not {}", () => {
    expect(CHECKED_WRITES.has("edit.addAsset")).toBe(true);
    expect(EMPTY_AS_OBJECT.has("edit.addAsset")).toBe(false);
    expect(ROUTE_REFUSALS.has("edit.addAsset")).toBe(true);
    expect(CHECKED_BODY_LIMITS.get("edit.addAsset")).toBe(ADD_ASSET_BODY_MAX);
    expect(ADD_ASSET_BODY_MAX).toBe(MAX_EDIT_BODY);
    expect(ADD_ASSET_BODY_MAX).toBeGreaterThan(MAX_CHECKED_BODY);
  });

  it.each([
    [{}, MEDIA],
    [{ name: "logo.svg" }, MEDIA],
    [{ mediaType: "image/gif", data: "eA==" }, MEDIA],
    [{ mediaType: 5, data: "eA==" }, MEDIA],
    [{ mediaType: "image/png" }, BASE64],
    [{ mediaType: "image/png", data: "" }, BASE64],
    [{ mediaType: "image/png", data: 7 }, BASE64],
    [{ mediaType: "image/png", data: "data:image/png;base64,eA==" }, BASE64],
    [{ mediaType: "image/png", data: "not base64!" }, BASE64],
    [[], MEDIA],
    [null, MEDIA],
    [7, MEDIA],
    ["logo", MEDIA],
  ])("refuses %j as the route does: 400 with its sentence", async (body, error) => {
    const reply = await routed(body);
    expect(reply).toEqual({ status: 400, json: { ok: false, error } });
    expect(reply).toEqual(await own(body));
  });

  it("refuses a file over 2 MB, read past the check's usual 1 MiB, in the route's words", async () => {
    const body = { name: "huge.png", mediaType: "image/png", data: Buffer.alloc(2 * 1024 * 1024 + 3, 1).toString("base64") };
    expect(text(body).length).toBeGreaterThan(MAX_CHECKED_BODY);
    const reply = await routed(body);
    expect(reply.status).toBe(400);
    expect(String(reply.json.error)).toMatch(/^That file is 2\.0 MB; assets can be at most 2\.0 MB$/);
    expect(reply.json).not.toHaveProperty("reason");
    expect(reply).toEqual(await own(body));
  });

  it("leaves what the schema refuses but core takes, and what only prepareAsset judges, to the route", async () => {
    for (const body of [
      // A `name` that is not a string: the schema refuses it, core reads it as no name.
      { name: 7, mediaType: "image/svg+xml", data: unsafeSvg() },
      // Valid for the schema and core's parser; prepareAsset refuses the file.
      { name: "x.svg", mediaType: "image/svg+xml", data: unsafeSvg() },
      { name: "x.svg", mediaType: "image/svg+xml", data: b64("<p>no svg</p>") },
    ]) {
      const reply = await routed(body);
      expect(reply.status, JSON.stringify(body.name)).toBe(400);
      expect(String(reply.json.error)).not.toMatch(/invalid request:/);
      expect(reply).toEqual(await own(body));
    }
    expect((await routed({ name: 7, mediaType: "image/svg+xml", data: unsafeSvg() })).json.error).toBe(SVG_SCRIPT);
    expect(assetFiles()).toEqual([]);
  });

  it("leaves an empty body and one that is not JSON to the route", async () => {
    for (const raw of ["", "   ", "{nope"]) {
      const reply = await routed({ raw });
      expect(reply, raw).toEqual({ status: 400, json: { ok: false, error: "Body must be JSON: { name, mediaType, data }" } });
      expect(reply).toEqual(await own({ raw }));
    }
  });

  it("reads a file well over the check's usual 1 MiB up to the route's own limit; over it, the route's too-large", async () => {
    // 1.5 MB of SVG: past the check's cap, under core's 2 MB, so the route reads all of it and prepareAsset judges it.
    const body = { name: "big.svg", mediaType: "image/svg+xml", data: unsafeSvg(1_500_000) };
    expect(text(body).length).toBeGreaterThan(MAX_CHECKED_BODY);
    const reply = await routed(body);
    expect(reply).toEqual({ status: 400, json: { ok: false, error: SVG_SCRIPT } });
    expect(reply).toEqual(await own(body));
    // Over the route's limit: its own too-large refusal (edit-routes/shared.ts `readBody`). The bare route destroys
    // the request once it is over, so the reply is compared with its words rather than a second request.
    const over = await routed({ raw: " ".repeat(ADD_ASSET_BODY_MAX + 1) });
    expect(over).toEqual({ status: 400, json: { ok: false, error: "Request body is too large" } });
  });

  it("still adds a valid file through the router, as its own file in the assets folder", async () => {
    const data = b64('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>');
    const reply = await routed({ name: "My Logo.svg", mediaType: "image/svg+xml", data });
    expect(reply.status).toBe(200);
    expect(reply.json).toMatchObject({ ok: true, path: "src/assets/my-logo.svg", folder: { folder: "src/assets" } });
    expect(assetFiles()).toEqual(["my-logo.svg"]);
    // The bare route answers the same body the same way (a free name next to the first).
    const second = await own({ name: "My Logo.svg", mediaType: "image/svg+xml", data });
    expect(second).toMatchObject({ status: 200, json: { ok: true, path: "src/assets/my-logo-2.svg" } });
  });
});
