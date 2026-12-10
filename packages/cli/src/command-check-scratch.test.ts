/**
 * Storing a Scratch reference image is checked by the router's command check (#12, the over-cap item): its body is
 * read up to the route's own limit (CHECKED_BODY_LIMITS, an 8 MB image in base64), so an image over the check's usual
 * 1 MiB still reaches the route, and a body without a `data` string is refused in the route's words
 * (SCRATCH_IMAGE_REFUSALS). Every reply is compared with the bare route's, with nothing in front.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SCRATCH_IMAGE_MAX } from "@inspa/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECKED_BODY_LIMITS, CHECKED_WRITES, EMPTY_AS_OBJECT, MAX_CHECKED_BODY, ROUTE_REFUSALS } from "./command-check.js";
import { createScratchImageRoutes, SCRATCH_IMAGE_BODY_MAX, SCRATCH_IMAGE_DATA_REFUSAL } from "./routes/scratch-images.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const PATH = "/api/scratch/images";

let root: string;
let server: InspaServer;
let bare: Server;
let barePort: number;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "inspa-checked-scratch-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  writeFileSync(join(root, "README.md"), "hi\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://127.0.0.1:9/", port: 0, projectRoot: root });
  // The same route with nothing in front: what it answers on its own.
  const handle = createScratchImageRoutes({ appUrl: "http://127.0.0.1:9/", projectRoot: root });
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

/** A PNG of `size` bytes: the signature, then padding (core sniffs the first bytes only). */
function png(size: number): string {
  const bytes = Buffer.alloc(size, 7);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  return bytes.toString("base64");
}

describe("storing a Scratch image is checked by the router, at the route's own limit and in its words (#12)", () => {
  it("lists the write as checked, an empty body as {}, read up to the route's limit, with the route's refusal", () => {
    expect(CHECKED_WRITES.has("canvas.addScratchImage")).toBe(true);
    expect(EMPTY_AS_OBJECT.has("canvas.addScratchImage")).toBe(true);
    expect(ROUTE_REFUSALS.has("canvas.addScratchImage")).toBe(true);
    expect(CHECKED_BODY_LIMITS.get("canvas.addScratchImage")).toBe(SCRATCH_IMAGE_BODY_MAX);
    expect(SCRATCH_IMAGE_BODY_MAX).toBeGreaterThan(MAX_CHECKED_BODY);
  });

  it.each([[{ raw: "" }], [{ raw: "   " }], [{}], [{ data: 7 }], [{ data: null }], [[]], ["abc"], [7], [null]])(
    "refuses %j as the route does: 400 with its sentence",
    async (body) => {
      const reply = await routed(body);
      expect(reply).toEqual({ status: 400, json: { error: SCRATCH_IMAGE_DATA_REFUSAL } });
      expect(reply).toEqual(await own(body));
    },
  );

  it("leaves a data string the schema refuses to the route, which lets core say what is wrong", async () => {
    for (const data of ["not base64!", "", "aGVsbG8gd29ybGQ="]) {
      const reply = await routed({ data });
      expect(reply.status, data).toBe(400);
      expect(String(reply.json.error)).toMatch(/^Only PNG, JPEG, WebP and GIF/);
      expect(reply).toEqual(await own({ data }));
    }
  });

  it("leaves a body that is not JSON to the route", async () => {
    const reply = await routed({ raw: "{nope" });
    expect(reply.status).toBe(400);
    expect(reply).toEqual(await own({ raw: "{nope" }));
  });

  it("stores an image well over the check's usual 1 MiB: the body is read up to the route's own limit", async () => {
    const body = { data: png(3 * 1024 * 1024) };
    expect(text(body).length).toBeGreaterThan(MAX_CHECKED_BODY);
    const reply = await routed(body);
    expect(reply.status).toBe(201);
    expect(String(reply.json.name)).toMatch(/^[0-9a-f]{16}\.png$/);
    expect(reply).toEqual(await own(body));
  });

  it("answers an image over 8 MB as the route does", async () => {
    // Just over the image limit, still under the body limit: core refuses it.
    const big = { data: png(SCRATCH_IMAGE_MAX + 1) };
    expect(text(big).length).toBeLessThan(SCRATCH_IMAGE_BODY_MAX);
    const reply = await routed(big);
    expect(reply.status).toBe(400);
    expect(String(reply.json.error)).toMatch(/at most 8 MB/);
    expect(reply).toEqual(await own(big));
    // Over the body limit: the route's own too-large refusal.
    const huge = { raw: " ".repeat(SCRATCH_IMAGE_BODY_MAX + 1) };
    const over = await routed(huge);
    expect(over).toEqual({ status: 400, json: { error: "Request body is too large" } });
    expect(over).toEqual(await own(huge));
  });
});
