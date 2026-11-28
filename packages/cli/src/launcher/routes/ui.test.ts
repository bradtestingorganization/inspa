// The launcher serves its own page (#1465): launcher.html at `/`, the build's assets, nothing else.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { startLauncherServer, type LauncherServer } from "../server.js";

const dir = mkdtempSync(path.join(tmpdir(), "inspa-launcher-ui-"));
const before = process.env.INSPA_UI_DIR;
let server: LauncherServer | undefined;

const sessions = { open: () => Promise.reject(new Error("unused")), list: () => [], stop: async () => false, closeAll: async () => {} };

async function get(route: string): Promise<Response> {
  server ??= await startLauncherServer({ port: 0, sessions });
  return fetch(new URL(route, server.url));
}

beforeAll(() => {
  mkdirSync(path.join(dir, "assets"));
  writeFileSync(path.join(dir, "launcher.html"), "<!doctype html><title>Inspa</title><p>launcher page</p>");
  writeFileSync(path.join(dir, "index.html"), "<!doctype html><p>the editor</p>");
  writeFileSync(path.join(dir, "assets", "launcher-abc.js"), "console.log('launcher')");
  writeFileSync(path.join(dir, "favicon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  writeFileSync(path.join(dir, "..", "inspa-launcher-ui-secret.txt"), "outside");
  process.env.INSPA_UI_DIR = dir;
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  process.env.INSPA_UI_DIR = dir;
});

afterAll(() => {
  if (before === undefined) delete process.env.INSPA_UI_DIR;
  else process.env.INSPA_UI_DIR = before;
  rmSync(dir, { recursive: true, force: true });
  rmSync(path.join(dir, "..", "inspa-launcher-ui-secret.txt"), { force: true });
});

describe("launcher page route", () => {
  it("serves launcher.html at / and the build's files beside it", async () => {
    const page = await get("/");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toMatch(/^text\/html/);
    expect(page.headers.get("cache-control")).toBe("no-cache");
    const csp = page.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("connect-src 'self' ws://127.0.0.1:*");
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    expect(await page.text()).toContain("launcher page");
    expect(await (await get("/launcher.html")).text()).toContain("launcher page");
    const js = await get("/assets/launcher-abc.js");
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toMatch(/^text\/javascript/);
    expect(js.headers.get("cache-control")).toContain("immutable");
    expect((await get("/favicon.svg")).headers.get("content-type")).toBe("image/svg+xml");
  });

  it("serves nothing else: not the editor's page, a missing file, a folder, or a path outside the build", async () => {
    for (const route of ["/index.html", "/assets/nope.js", "/assets", "/assets/", "/nope", "/%2e%2e/inspa-launcher-ui-secret.txt", "/assets/..%2f..%2finspa-launcher-ui-secret.txt"]) {
      const res = await get(route);
      expect(res.status, route).toBe(404);
      expect(await res.json(), route).toEqual({ error: "not found" });
    }
  });

  it("leaves the API alone: an exact route wins, an unknown one is a JSON 404, and POST / is not a page", async () => {
    expect(((await (await get("/api/launcher/health")).json()) as { name: string }).name).toBe("inspa-launcher");
    const unknown = await get("/api/launcher/nope");
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: "not found" });
    const post = await fetch(new URL("/", server!.url), { method: "POST", headers: { "content-type": "application/json", "x-inspa-token": server!.token }, body: "{}" });
    expect(post.status).toBe(404);
  });

  it("says how to build the page when the UI is not built", async () => {
    process.env.INSPA_UI_DIR = path.join(dir, "assets");
    const res = await get("/");
    expect(res.status).toBe(503);
    expect(await res.text()).toMatch(/isn't built .*npm run build/);
  });
});
