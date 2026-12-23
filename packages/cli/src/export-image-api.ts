/**
 * Export as PNG (#471), no agent:
 *
 *   POST /api/export-image { scale: 1|2|3, route?, src?, usage?, width?, height? }  →  image/png bytes
 *   the same with `saveAs`                                                          →  { path }, saved in Downloads
 *
 * Opens the running app (the live session, so unsaved-to-git edits are in it) at `route` in the
 * shared headless screenshot browser with a `width`×`height` viewport (the canvas size; default
 * 1280×800) and `deviceScaleFactor` = `scale`, then shoots the selected element (`usage` = the
 * call site of a component instance, else `src`, as the handoff close-ups pick it) clipped to its
 * bounding box, or the whole page when neither is sent. The PNG's pixel size is the element's
 * CSS size × scale; `x-inspa-width` / `x-inspa-height` say it too.
 *
 * Errors are JSON `{ ok: false, reason, error, hint? }`: 400 `invalid-request`, 404 `not-found`
 * (the element isn't on that page), 503 `no-browser` (with the install hint `inspa doctor`
 * prints), 500 `export-failed`.
 *
 * Kept out of edit-api.ts: `server.ts` registers it with one line.
 */
import { writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { SCREENSHOT_BROWSER_FIX, ScreenshotsUnavailableError, sharedScreenshotBrowser, shortError, srcSelector } from "@inspa/core";
import { parseRoute, shotUrl } from "./edit-api.js";
import { saveToDownloads } from "./export-save.js";
import { bodyErrorStatus, parseJsonText, readBody, sendJson } from "./http.js";

export type ExportScale = 1 | 2 | 3;

export interface ExportShot {
  /** Absolute URL of the page to open. */
  url: string;
  /** CSS viewport size. */
  width: number;
  height: number;
  scale: ExportScale;
  /** CSS selector of the element to clip to; undefined = the whole page. */
  selector?: string;
  /** The file name to save it under, in Downloads. */
  saveAs?: string;
}

/** Takes the shot and returns PNG bytes. Throws {@link ExportNotFoundError} / {@link ScreenshotsUnavailableError}. */
export type ExportShooter = (shot: ExportShot) => Promise<Buffer>;

export class ExportNotFoundError extends Error {
  override name = "ExportNotFoundError";
}

export interface ExportImageApiOptions {
  /** The running app (the dev server serving the session's working tree). */
  appUrl: string;
  /** Injectable for tests; default: Playwright through the shared screenshot browser. */
  shoot?: ExportShooter;
  /** How long to wait for the element to show up (default 10 s). */
  elementTimeoutMs?: number;
}

const MAX_BODY = 16 * 1024;
const MAX_SIDE = 4000;

/** Default shooter: one fresh context per export, so the scale factor is exact. */
export function playwrightExportShooter(elementTimeoutMs = 10_000): ExportShooter {
  return async (shot) => {
    const browser = await sharedScreenshotBrowser().launch();
    try {
      const context = await browser.newContext({ viewport: { width: shot.width, height: shot.height }, deviceScaleFactor: shot.scale });
      const page = await context.newPage();
      await page.goto(shot.url, { waitUntil: "load" });
      await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
      if (!shot.selector) return await page.screenshot({ type: "png", fullPage: true, animations: "disabled" });
      const el = page.locator(shot.selector).first();
      try {
        await el.waitFor({ state: "visible", timeout: elementTimeoutMs });
      } catch {
        throw new ExportNotFoundError("The selected element isn't visible on that page. Select it again and retry.");
      }
      return await el.screenshot({ type: "png", animations: "disabled" });
    } finally {
      // Not awaited (#1647): the PNG is already in hand, and shutting Chrome down takes 2-9 s on a
      // busy machine, which the designer would otherwise wait for (and two exports overran 30 s).
      void browser.close().catch(() => undefined);
    }
  };
}

/** Width and height of a PNG from its IHDR chunk, or null when it isn't one. */
export function pngSize(buf: Uint8Array): { width: number; height: number } | null {
  if (buf.length < 24 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}


const side = (v: unknown, name: string, fallback: number): number => {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 50 || v > MAX_SIDE) throw new Error(`${name} must be a number between 50 and ${MAX_SIDE}`);
  return Math.round(v);
};

const srcText = (v: unknown, name: string): string | undefined => {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || v.length > 1000 || [...v].some((c) => c.charCodeAt(0) < 0x20)) throw new Error(`${name} must be a file:line:col string`);
  return v;
};

/** Validate the request body into a shot (without the URL's origin). Throws on bad input. */
export function parseExportRequest(raw: string, appUrl: string): ExportShot {
  const body = parseJsonText(raw || "{}") as Record<string, unknown>; // never a bare JSON.parse: its message quotes the body (#1572)
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Body must be a JSON object");
  if (body.scale !== 1 && body.scale !== 2 && body.scale !== 3) throw new Error("scale must be 1, 2 or 3");
  const src = srcText(body.src, "src");
  const usage = srcText(body.usage, "usage");
  const selector = usage ? `[data-inspa-usage="${usage.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"]` : src ? srcSelector(src) : undefined;
  return {
    url: shotUrl(appUrl, parseRoute(body.route)),
    width: side(body.width, "width", 1280),
    height: side(body.height, "height", 800),
    scale: body.scale,
    ...(selector ? { selector } : {}),
    ...(typeof body.saveAs === "string" && body.saveAs ? { saveAs: body.saveAs } : {}),
  };
}

/** The request handler; returns true when it handled the request. */
export function createExportImageApi(opts: ExportImageApiOptions) {
  const shoot = opts.shoot ?? playwrightExportShooter(opts.elementTimeoutMs);

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let shot: ExportShot;
    try {
      shot = parseExportRequest(await readBody(req, { maxBytes: MAX_BODY }), opts.appUrl);
    } catch (e) {
      return sendJson(res, bodyErrorStatus(e), { ok: false, reason: "invalid-request", error: (e as Error).message });
    }
    let png: Buffer;
    try {
      png = await shoot(shot);
    } catch (e) {
      if (e instanceof ScreenshotsUnavailableError) {
        return sendJson(res, 503, {
          ok: false,
          reason: "no-browser",
          error: `No screenshot browser: ${e.message}.`,
          hint: SCREENSHOT_BROWSER_FIX,
        });
      }
      if (e instanceof ExportNotFoundError) return sendJson(res, 404, { ok: false, reason: "not-found", error: e.message });
      return sendJson(res, 500, { ok: false, reason: "export-failed", error: `Export failed: ${shortError(e)}` });
    }
    if (shot.saveAs) {
      const path = await saveToDownloads(shot.saveAs, (to) => writeFile(to, png, { flag: "wx" })).catch((e: unknown) => e as Error);
      return typeof path === "string" ? sendJson(res, 200, { path }) : sendJson(res, 409, { ok: false, reason: "export-failed", error: path.message });
    }
    const size = pngSize(png);
    res.writeHead(200, {
      "content-type": "image/png",
      "content-length": String(png.length),
      "cache-control": "no-store",
      ...(size ? { "x-inspa-width": String(size.width), "x-inspa-height": String(size.height) } : {}),
    });
    res.end(png);
  }

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path !== "/api/export-image") return false;
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST", "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Use POST" }));
      return true;
    }
    handle(req, res).catch((e: unknown) => {
      if (!res.headersSent) sendJson(res, 500, { ok: false, reason: "export-failed", error: (e as Error).message });
    });
    return true;
  };
}
