/**
 * Replace image's write is checked by the router's command check (#12, the over-cap item): its body is read up to the
 * route's own limit (CHECKED_BODY_LIMITS, a 2 MB upload in base64), so an upload over the check's usual 1 MiB still
 * reaches the route, and a body the route refuses is refused in the route's words (REPLACE_IMAGE_REFUSALS, the same
 * reader the route uses). Every reply is compared with the bare route's, with nothing in front.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECKED_BODY_LIMITS, CHECKED_WRITES, EMPTY_AS_OBJECT, MAX_CHECKED_BODY, ROUTE_REFUSALS } from "./command-check.js";
import { createReplaceImageApi } from "./replace-image-api.js";
import { REPLACE_IMAGE_BODY_MAX } from "./replace-image-body.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const PATH = "/api/replace-image";
const APP = `import logoUrl from "./assets/logo.svg";\n\nexport function App() {\n  return <main><img src={logoUrl} alt="Acme" /></main>;\n}\n`;

let root: string;
let server: InspaServer;
let bare: Server;
let barePort: number;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "inspa-checked-replace-image-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  mkdirSync(join(root, "src/assets"), { recursive: true });
  writeFileSync(join(root, "src/assets/logo.svg"), `<svg xmlns="http://www.w3.org/2000/svg"/>`);
  writeFileSync(join(root, "src/App.tsx"), APP);
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://127.0.0.1:9/", port: 0, projectRoot: root, edit: { root } });
  // The same route with nothing in front: what it answers on its own.
  const handle = createReplaceImageApi({ root });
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
      res.on("end", () => ok({ status: res.statusCode ?? 0, json: JSON.parse(text) as Record<string, unknown> }));
    });
    req.on("error", fail);
    req.end(body);
  });
}

/** Send `body` as JSON; `{ raw }` sends that text as it is. */
const text = (body: unknown) => (body && typeof body === "object" && "raw" in body ? String(body.raw) : JSON.stringify(body));
const routed = (body: unknown) => send(server.port, text(body));
const own = (body: unknown) => send(barePort, text(body));

describe("Replace image is checked by the router, at the route's own limit and in its words (#12)", () => {
  it("lists the write as checked, read up to the route's limit, with the route's refusal; an empty body is not {}", () => {
    expect(CHECKED_WRITES.has("edit.replaceImage")).toBe(true);
    expect(EMPTY_AS_OBJECT.has("edit.replaceImage")).toBe(false);
    expect(ROUTE_REFUSALS.has("edit.replaceImage")).toBe(true);
    expect(CHECKED_BODY_LIMITS.get("edit.replaceImage")).toBe(REPLACE_IMAGE_BODY_MAX);
    expect(REPLACE_IMAGE_BODY_MAX).toBeGreaterThan(MAX_CHECKED_BODY);
  });

  it.each([
    [{}, "target is required"],
    [{ target: "  ", asset: "src/assets/logo.svg" }, "target is required"],
    [{ target: 7 }, "target is required"],
    [{ target: "src/App.tsx:4:16" }, "Send either asset or upload"],
    [
      { target: "src/App.tsx:4:16", asset: "src/assets/logo.svg", upload: { name: "a.png", mediaType: "image/png", data: "eA==" } },
      "Send either asset or upload",
    ],
    [{ target: "src/App.tsx:4:16", asset: 7 }, "asset must be a repo path"],
    [{ target: "src/App.tsx:4:16", asset: "" }, "asset must be a repo path"],
    [{ target: "src/App.tsx:4:16", upload: "x" }, "upload must be { name, mediaType, data }"],
    [[], "target is required"],
    [null, "Body must be a JSON object"],
    [7, "Body must be a JSON object"],
  ])("refuses %j as the route does: 400 with its sentence", async (body, error) => {
    const reply = await routed(body);
    expect(reply).toEqual({ status: 400, json: { ok: false, error, reason: "invalid-request" } });
    expect(reply).toEqual(await own(body));
  });

  it("leaves what the schema refuses but the route takes to the route and core", async () => {
    for (const body of [
      // No image path: core's 422 says so.
      { target: "src/App.tsx:4:16", asset: "src/App.tsx" },
      { target: "src/App.tsx:4:16", asset: "../outside.png" },
      // An upload core judges (not a PNG it can read).
      { target: "src/App.tsx:4:16", upload: { name: "a.png", mediaType: "image/png", data: "not base64!" } },
      // A target in no file, with a route the route drops.
      { target: "src/Nope.tsx:1:1", asset: "src/assets/logo.svg", route: "//evil" },
    ]) {
      const reply = await routed(body);
      expect(reply.status, JSON.stringify(body)).not.toBe(200);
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

  it("reads a body well over the check's usual 1 MiB up to the route's own limit", async () => {
    const data = Buffer.alloc(1536 * 1024, 7).toString("base64");
    const body = { target: "src/Nope.tsx:1:1", upload: { name: "big.png", mediaType: "image/png", data } };
    expect(text(body).length).toBeGreaterThan(MAX_CHECKED_BODY);
    expect(text(body).length).toBeLessThan(REPLACE_IMAGE_BODY_MAX);
    const reply = await routed(body);
    expect(reply.status).not.toBe(413);
    expect(reply).toEqual(await own(body));
    // Over the route's limit: its own too-large refusal.
    const huge = { raw: " ".repeat(REPLACE_IMAGE_BODY_MAX + 1) };
    const over = await routed(huge);
    expect(over.status).toBe(413);
    expect(over).toEqual(await own(huge));
  });
});
