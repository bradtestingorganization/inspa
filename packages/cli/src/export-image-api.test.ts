import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScreenshotsUnavailableError, SCREENSHOT_BROWSER_FIX } from "@inspa/core";
import {
  createExportImageApi,
  ExportNotFoundError,
  parseExportRequest,
  playwrightExportShooter,
  pngSize,
  ShotError,
  type ExportShooter,
  type ExportShot,
} from "./export-image-api.js";

const listen = (s: Server) => new Promise<string>((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
const close = (s: Server) => new Promise<void>((r) => s.close(() => r()));

/** A 1×1 PNG header is enough for pngSize. */
function fakePng(width: number, height: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

let api: Server | undefined;
let app: Server | undefined;

async function startApi(appUrl: string, shoot?: ExportShooter): Promise<string> {
  const handle = createExportImageApi({ appUrl, ...(shoot ? { shoot } : {}), elementTimeoutMs: 3000 });
  api = createServer((req, res) => {
    if (!handle(req, res, new URL(req.url ?? "/", "http://x").pathname)) res.writeHead(404).end();
  });
  return listen(api);
}

const post = (base: string, body: unknown) =>
  fetch(`${base}/api/export-image`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

afterEach(async () => {
  if (api) await close(api);
  if (app) await close(app);
  api = app = undefined;
});

describe("parseExportRequest", () => {
  it("builds the shot: route on the app origin, canvas size, the element's selector", () => {
    expect(
      parseExportRequest(JSON.stringify({ scale: 2, route: "/invoices?state=empty", src: "src/A.tsx:4:7", width: 390, height: 844 }), "http://127.0.0.1:5173/"),
    ).toEqual({
      url: "http://127.0.0.1:5173/invoices?state=empty",
      width: 390,
      height: 844,
      scale: 2,
      selector: '[data-inspa-src="src/A.tsx:4:7"]',
    });
  });
  it("prefers the instance's call site, defaults to 1280×800 and the whole page", () => {
    expect(parseExportRequest(JSON.stringify({ scale: 3, src: "src/Button.tsx:3:5", usage: "src/Page.tsx:9:11" }), "http://h/").selector).toBe(
      '[data-inspa-usage="src/Page.tsx:9:11"]',
    );
    const whole = parseExportRequest(JSON.stringify({ scale: 1 }), "http://h/");
    expect(whole).toEqual({ url: "http://h/", width: 1280, height: 800, scale: 1 });
  });
  it("never leaves the app's origin and rejects bad input", () => {
    expect(parseExportRequest(JSON.stringify({ scale: 1, route: "//evil.example/x" }), "http://h/").url).toBe("http://h/");
    expect(() => parseExportRequest(JSON.stringify({ scale: 4 }), "http://h/")).toThrow(/scale/);
    expect(() => parseExportRequest(JSON.stringify({ scale: 2, width: 10 }), "http://h/")).toThrow(/width/);
    expect(() => parseExportRequest("[1]", "http://h/")).toThrow(/scale|object/);
  });
});

describe("POST /api/export-images (fake shooter)", () => {
  const several = (base: string, body: unknown) =>
    fetch(`${base}/api/export-images`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const page = (name: string, over = {}) => ({ name, route: "/", width: 400, height: 300, ...over });
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "inspa-export-image-"));
    vi.stubEnv("HOME", home).stubEnv("USERPROFILE", home);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });
  const shootAll: ExportShooter = async (shots) => shots.map(() => fakePng(1, 1));

  it("one is sent as it is, several as a zip", async () => {
    const shots: ExportShot[] = [];
    const base = await startApi("http://h/", async (s) => (shots.push(...s), shootAll(s)));
    const one = await several(base, { images: [page("Pay now", { route: "/pay", src: "a.tsx:1:1", theme: "dark" })], scale: 2, type: "jpg", scheme: "dark" });
    expect([one.headers.get("content-type"), one.headers.get("content-disposition")]).toEqual(["image/jpeg", "attachment; filename*=UTF-8''Pay-now%402x.jpg"]);
    expect(shots[0]).toEqual({
      url: "http://h/pay",
      width: 400,
      height: 300,
      scale: 2,
      type: "jpg",
      scheme: "dark",
      theme: "dark",
      selector: '[data-inspa-src="a.tsx:1:1"]',
    });
    const two = await several(base, { images: [page("A"), page("B")], scale: 1, type: "png" });
    expect(two.headers.get("content-disposition")).toContain("app-images.zip");
    expect(Buffer.from(await two.arrayBuffer()).toString("latin1")).toContain("app-images/B.png");
  });
  it("saved: one file in Downloads whatever its name asks for, several in a folder, no name twice", async () => {
    const base = await startApi("http://h/", shootAll);
    const save = async (images: object[]) => ((await (await several(base, { images, scale: 1, type: "webp", save: true })).json()) as { path: string }).path;
    expect(await save([page("../../Pay now")])).toBe(join(home, "Downloads", "Pay-now.webp"));
    const folder = await save([page("Home"), page("home"), page("…")]);
    expect(folder).toBe(join(home, "Downloads", "app-images"));
    expect(readdirSync(folder).sort()).toEqual(["Home.webp", "home-2.webp", "page.webp"]);
    expect(await save([page("A"), page("B")])).toBe(join(home, "Downloads", "app-images-2"));
  });
  it("says which page couldn't be saved, and refuses what it can't read", async () => {
    const base = await startApi("http://h/", async () => {
      throw new ShotError(1, new Error("net::ERR_ABORTED"));
    });
    const res = await several(base, { images: [page("A"), page("Billing")], scale: 1, type: "png" });
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([
      409,
      "Billing couldn't be saved. Check that it shows on the canvas, or leave it out.",
    ]);
    expect((await several(base, { images: [], scale: 1, type: "png" })).status).toBe(400);
    expect((await several(base, { images: [page("A")], scale: 1, type: "gif" })).status).toBe(400);
  });
});

describe("POST /api/export-image (fake shooter)", () => {
  it("returns the PNG bytes with their pixel size", async () => {
    const shots: ExportShot[] = [];
    const base = await startApi("http://127.0.0.1:5173/", async (s) => {
      shots.push(...s);
      return [fakePng(200, 80)];
    });
    const res = await post(base, { scale: 2, src: "src/A.tsx:1:1", route: "/settings", width: 800, height: 600 });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-inspa-width")).toBe("200");
    expect(pngSize(new Uint8Array(await res.arrayBuffer()))).toEqual({ width: 200, height: 80 });
    expect(shots).toEqual([{ url: "http://127.0.0.1:5173/settings", width: 800, height: 600, scale: 2, selector: '[data-inspa-src="src/A.tsx:1:1"]' }]);
  });
  it("no screenshot browser → 503 with the install hint the handoff uses", async () => {
    const base = await startApi("http://h/", async () => {
      throw new ScreenshotsUnavailableError("no Edge or Chrome was found, and downloading the screenshot browser failed (offline)");
    });
    const res = await post(base, { scale: 1 });
    expect(res.status).toBe(503);
    const body = (await res.json()) as Record<string, string>;
    expect(body.reason).toBe("no-browser");
    expect(body.error).toMatch(/No screenshot browser: no Edge or Chrome/);
    expect(body.hint).toBe(SCREENSHOT_BROWSER_FIX);
  });
  it("element not on the page → 404; bad request → 400; GET → 405", async () => {
    const base = await startApi("http://h/", async () => {
      throw new ExportNotFoundError("The selected element isn't visible on that page.");
    });
    expect((await post(base, { scale: 2, src: "a.tsx:1:1" })).status).toBe(404);
    const bad = await post(base, { scale: 5 });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { reason: string }).reason).toBe("invalid-request");
    expect((await fetch(`${base}/api/export-image`)).status).toBe(405);
  });
});

// Real headless browser against a fixture page (skipped when Playwright's Chromium isn't installed).
const chromiumAvailable = await (async () => {
  try {
    const { chromium } = await import("playwright");
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();

describe.skipIf(!chromiumAvailable)("POST /api/export-image (real browser, fixture page)", () => {
  let appUrl: string;
  beforeEach(async () => {
    app = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(
        `<!doctype html><html><body style="margin:0">` +
          `<div style="height:40px"></div>` +
          `<section data-inspa-src="src/Card.tsx:3:5" style="width:150px;height:70px;margin-left:20px;background:#3355ff"></section>` +
          `<style>i{display:block;width:10px;height:10px}@media (prefers-color-scheme:dark){i{width:30px}}</style><i data-inspa-src="src/Dark.tsx:1:1"></i>` +
          `</body></html>`,
      );
    });
    appUrl = `${await listen(app)}/`;
  });

  it("clips to the element at 2x: the PNG is 300×140", async () => {
    const base = await startApi(appUrl);
    const res = await post(base, { scale: 2, src: "src/Card.tsx:3:5", width: 400, height: 300 });
    expect(res.status, await res.clone().text()).toBe(200);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(pngSize(bytes)).toEqual({ width: 300, height: 140 });
  }, 30_000);

  it("whole screen at 1x is the viewport width; a missing element is a 404", async () => {
    const base = await startApi(appUrl);
    const whole = await post(base, { scale: 1, width: 400, height: 300 });
    expect(whole.status).toBe(200);
    expect(pngSize(new Uint8Array(await whole.arrayBuffer()))?.width).toBe(400);
    const missing = await post(base, { scale: 1, src: "src/Nope.tsx:1:1", width: 400, height: 300 });
    expect(missing.status).toBe(404);
  }, 30_000);

  it("is in the theme picked for the app, whatever the computer's", async () => {
    const shot = { url: appUrl, width: 400, height: 300, scale: 1 as const, selector: '[data-inspa-src="src/Dark.tsx:1:1"]' };
    const images = await playwrightExportShooter()([
      { ...shot, theme: "dark", scheme: "light" },
      { ...shot, theme: "light", scheme: "dark" },
      { ...shot, scheme: "dark" },
    ]);
    expect(images.map((i) => pngSize(i)?.width)).toEqual([30, 10, 30]);
  }, 60_000);

  it("JPG and WebP at 3x, of several pages, in the viewer's color scheme", async () => {
    const shots = (["jpg", "webp", "png"] as const).map((type) => ({ url: appUrl, width: 400, height: 300, scale: 3 as const, type }));
    const [jpg, webp, png] = await playwrightExportShooter()(shots);
    expect(jpg!.subarray(0, 3).toString("hex")).toBe("ffd8ff");
    expect(webp!.subarray(8, 12).toString("latin1")).toBe("WEBP");
    expect(pngSize(png!)?.width).toBe(1200);
  }, 60_000);
});
