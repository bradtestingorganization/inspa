/**
 * Images of the running app, no agent:
 *
 *   POST /api/export-image { scale: 1|2|3, route?, src?, usage?, width?, height? }  →  image/png bytes (#471)
 *   POST /api/export-images (protocol `export.images`)                              →  Export › Image: several, PNG, JPG or WebP
 *
 * Opens the app (the live session, so unsaved-to-git edits are in it) at `route` in the shared headless screenshot
 * browser with a `width`×`height` viewport (the canvas size; default 1280×800) and `deviceScaleFactor` = `scale`, then
 * shoots the selected element (`usage` = the call site of a component instance, else `src`, as the handoff close-ups
 * pick it) clipped to its bounding box, or the whole page when neither is sent. The image's pixel size is the CSS size
 * × scale; for one PNG `x-inspa-width` / `x-inspa-height` say it too.
 *
 * Errors are JSON `{ ok: false, reason, error, hint? }`: 400 `invalid-request`, 404 `not-found`
 * (the element isn't on that page), 503 `no-browser` (with the install hint `inspa doctor`
 * prints), 500 `export-failed`.
 */
import { createReadStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { ExportError, SCREENSHOT_BROWSER_FIX, ScreenshotsUnavailableError, sharedScreenshotBrowser, shortError, srcSelector, zipOf } from "@inspa/core";
import { exportImagesCommand, type ImageType, type StateRecipe } from "@inspa/protocol";
import { forceTheme, HIDE_DEV_OVERLAY, PAGE_READY, READY_TIMEOUT_MS, replayState } from "./canvas-shot-api.js";
import { parseRoute, shotUrl } from "./edit-api.js";
import { saveToDownloads } from "./export-save.js";
import { attachment, bodyErrorStatus, parseJsonText, readBody, sendJson } from "./http.js";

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
  /** Default PNG. */
  type?: ImageType;
  /** The color scheme of the viewer's computer; default light. */
  scheme?: "light" | "dark";
  /** One of the app's own themes. */
  theme?: string;
  /** The pinned state the page is in. */
  recipe?: StateRecipe;
}

/** Takes the shots with one browser, in order. Throws {@link ExportNotFoundError} / {@link ScreenshotsUnavailableError}, or a {@link ShotError} saying which shot. */
export type ExportShooter = (shots: readonly ExportShot[]) => Promise<Buffer[]>;

export class ExportNotFoundError extends Error {
  override name = "ExportNotFoundError";
}
/** Too tall or wide for the image type at that size. */
export class ExportTooLargeError extends Error {
  override name = "ExportTooLargeError";
}
/** Shot `index` failed because of `cause`. */
export class ShotError extends Error {
  constructor(
    readonly index: number,
    override readonly cause: unknown,
  ) {
    super(shortError(cause));
  }
}

export interface ExportImageApiOptions {
  /** The running app (the dev server serving the session's working tree). */
  appUrl: string;
  /** What the project is called: several images are saved as `<name>-images`. */
  projectName?: () => Promise<string>;
  /** Injectable for tests; default: Playwright through the shared screenshot browser. */
  shoot?: ExportShooter;
  /** How long to wait for the element to show up (default 10 s). */
  elementTimeoutMs?: number;
}

const MAX_BODY = 16 * 1024;
/** Many pages, some with a pinned state's recipe. */
const MAX_IMAGES_BODY = 2 * 1024 * 1024;
const MAX_SIDE = 4000;
/** Pages open at once. */
const AT_ONCE = 3;
const QUALITY = 92;
/** The longest side a WebP can have. */
const WEBP_MAX = 16_383;

type Browser = Awaited<ReturnType<ReturnType<typeof sharedScreenshotBrowser>["launch"]>>;

/** Default shooter: fresh contexts per export, so the scale factor is exact. */
export function playwrightExportShooter(elementTimeoutMs = 10_000): ExportShooter {
  const one = async (browser: Browser, shot: ExportShot): Promise<Buffer> => {
    const context = await browser.newContext({
      viewport: { width: shot.width, height: shot.height },
      deviceScaleFactor: shot.scale,
      // The theme too: an app that follows the computer has no other way to it.
      colorScheme: shot.theme === "light" || shot.theme === "dark" ? shot.theme : (shot.scheme ?? "light"),
    });
    try {
      const page = await context.newPage();
      await page.goto(shot.url, { waitUntil: "load" });
      await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
      await page.waitForFunction(PAGE_READY, undefined, { timeout: READY_TIMEOUT_MS }).catch(() => undefined);
      if (shot.theme) await forceTheme(page, shot.theme);
      if (shot.recipe) await replayState(page, shot.recipe);
      await page.evaluate(HIDE_DEV_OVERLAY).catch(() => undefined);
      const as =
        shot.type === "jpg" ? ({ type: "jpeg", quality: QUALITY, animations: "disabled" } as const) : ({ type: "png", animations: "disabled" } as const);
      let image: Buffer;
      if (shot.selector) {
        const el = page.locator(shot.selector).first();
        try {
          await el.waitFor({ state: "visible", timeout: elementTimeoutMs });
        } catch {
          throw new ExportNotFoundError("The selected element isn't visible on that page. Select it again and retry.");
        }
        image = await el.screenshot(as);
      } else image = await page.screenshot({ ...as, fullPage: true });
      return shot.type === "webp" ? await toWebp(browser, image) : image;
    } finally {
      await context.close().catch(() => undefined);
    }
  };
  return async (shots) => {
    const browser = await sharedScreenshotBrowser().launch();
    try {
      const images: Buffer[] = [];
      let next = 0;
      const work = async () => {
        while (next < shots.length) {
          const i = next++;
          images[i] = await one(browser, shots[i]!).catch((e: unknown) => {
            next = shots.length;
            throw new ShotError(i, e);
          });
        }
      };
      await Promise.all(Array.from({ length: Math.min(AT_ONCE, shots.length) }, work));
      return images;
    } finally {
      // Not awaited (#1647): the images are already in hand, and shutting Chrome down takes 2-9 s on a
      // busy machine, which the designer would otherwise wait for (and two exports overran 30 s).
      void browser.close().catch(() => undefined);
    }
  };
}

/** A PNG as a WebP. The screenshot browser draws it, as Playwright saves only PNG and JPEG; on a page of its own, as the app's may forbid it. */
async function toWebp(browser: Browser, png: Buffer): Promise<Buffer> {
  const size = pngSize(png);
  if (size && Math.max(size.width, size.height) > WEBP_MAX) throw new ExportTooLargeError("It is too long for WebP. Pick PNG or JPG, or a lower resolution.");
  const page = await browser.newPage();
  try {
    // A string script: this package has no DOM types.
    const url = (await page.evaluate(`(async () => {
      const img = new Image();
      img.src = "data:image/png;base64,${png.toString("base64")}";
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext("2d").drawImage(img, 0, 0);
      return c.toDataURL("image/webp", ${QUALITY / 100});
    })()`)) as string;
    if (!url.startsWith("data:image/webp;base64,")) throw new Error("the browser made no WebP");
    return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
  } finally {
    await page.close().catch(() => undefined);
  }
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

/** An element as the canvas names it; undefined for the whole page. */
const selectorOf = (src?: string, usage?: string) =>
  usage ? `[data-inspa-usage="${usage.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"]` : src ? srcSelector(src) : undefined;

/** Validate the request body into a shot (without the URL's origin). Throws on bad input. */
export function parseExportRequest(raw: string, appUrl: string): ExportShot {
  const body = parseJsonText(raw || "{}") as Record<string, unknown>; // never a bare JSON.parse: its message quotes the body (#1572)
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Body must be a JSON object");
  if (body.scale !== 1 && body.scale !== 2 && body.scale !== 3) throw new Error("scale must be 1, 2 or 3");
  const selector = selectorOf(srcText(body.src, "src"), srcText(body.usage, "usage"));
  return {
    url: shotUrl(appUrl, parseRoute(body.route)),
    width: side(body.width, "width", 1280),
    height: side(body.height, "height", 800),
    scale: body.scale,
    ...(selector ? { selector } : {}),
  };
}

/** `Invoices@2x.png`, one for each name: two pages may share theirs, and some disks see no difference in case. */
export function imageNames(names: readonly string[], scale: ExportScale, type: ImageType): string[] {
  const taken = new Set<string>();
  return names.map((name) => {
    const stem =
      name
        .replace(/[^\p{L}\p{N}]+/gu, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 80) || "page";
    let free = stem;
    for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${stem}-${n}`;
    taken.add(free.toLowerCase());
    return `${free}${scale === 1 ? "" : `@${scale}x`}.${type}`;
  });
}

const MIME = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" } as const;

/** The request handler; returns true when it handled the request. */
export function createExportImageApi(opts: ExportImageApiOptions) {
  const shoot = opts.shoot ?? playwrightExportShooter(opts.elementTimeoutMs);

  /** Says what went wrong. `names`: of the shots, when the person picked several. */
  function refuse(res: ServerResponse, thrown: unknown, names?: readonly string[]): void {
    const e = thrown instanceof ShotError ? thrown.cause : thrown;
    if (e instanceof ScreenshotsUnavailableError)
      return sendJson(res, 503, {
        ok: false,
        reason: "no-browser",
        error: `No screenshot browser: ${e.message}.`,
        hint: SCREENSHOT_BROWSER_FIX,
      });
    if (!names) {
      if (e instanceof ExportNotFoundError) return sendJson(res, 404, { ok: false, reason: "not-found", error: e.message });
      return sendJson(res, 500, { ok: false, reason: "export-failed", error: `Export failed: ${shortError(e)}` });
    }
    const name = thrown instanceof ShotError ? names[thrown.index] : undefined;
    const said = e instanceof ExportNotFoundError || e instanceof ExportTooLargeError || e instanceof ExportError;
    if (!said) console.error("Image export failed:", shortError(e));
    const why = said ? e.message : `Check that ${names.length > 1 ? "it shows on the canvas, or leave it out" : "it shows on the canvas, then try again"}.`;
    sendJson(res, 409, {
      ok: false,
      reason: "failed",
      error: name ? `${name} couldn't be saved. ${why}` : said ? why : "The images couldn't be saved. Try again.",
    });
  }

  async function single(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let shot: ExportShot;
    try {
      shot = parseExportRequest(await readBody(req, { maxBytes: MAX_BODY }), opts.appUrl);
    } catch (e) {
      return sendJson(res, bodyErrorStatus(e), { ok: false, reason: "invalid-request", error: (e as Error).message });
    }
    let png: Buffer;
    try {
      png = (await shoot([shot]))[0]!;
    } catch (e) {
      return refuse(res, e);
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

  async function several(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: ReturnType<typeof exportImagesCommand.request.parse>;
    try {
      body = exportImagesCommand.request.parse(parseJsonText(await readBody(req, { maxBytes: MAX_IMAGES_BODY })));
    } catch (e) {
      return sendJson(res, bodyErrorStatus(e), { ok: false, reason: "invalid-request", error: "Inspa couldn't read that request." });
    }
    const { images, scale, type, scheme, save } = body;
    try {
      const shots = await shoot(
        images.map(({ route, width, height, src, usage, theme, recipe }) => {
          const selector = selectorOf(src, usage);
          return {
            url: shotUrl(opts.appUrl, parseRoute(route)),
            width: Math.round(width),
            height: Math.round(height),
            scale,
            type,
            ...(scheme ? { scheme } : {}),
            ...(theme ? { theme } : {}),
            ...(recipe ? { recipe } : {}),
            ...(selector ? { selector } : {}),
          };
        }),
      );
      const names = imageNames(
        images.map((i) => i.name),
        scale,
        type,
      );
      if (shots.length === 1) {
        const [image, name] = [shots[0]!, names[0]!];
        if (save) return sendJson(res, 200, { path: await saveToDownloads(name, (to) => writeFile(to, image, { flag: "wx" })) });
        res.writeHead(200, attachment(MIME[type], name, image.length));
        return void res.end(image);
      }
      const all = `${(await opts.projectName?.().catch(() => null)) ?? "app"}-images`;
      const write = (dir: string) => Promise.all(shots.map((image, i) => writeFile(join(dir, names[i]!), image, { flag: "wx" })));
      if (save) return sendJson(res, 200, { path: await saveToDownloads(all, (to) => mkdir(to).then(() => write(to))) });
      await zipOf(all, write, async (file) => {
        res.writeHead(200, attachment("application/zip", `${all}.zip`, (await stat(file)).size));
        await pipeline(createReadStream(file), res).catch(() => undefined); // the browser went away
      });
    } catch (e) {
      if (res.headersSent) return void res.destroy();
      refuse(
        res,
        e,
        images.map((i) => i.name),
      );
    }
  }

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    const handle = path === "/api/export-image" ? single : path === "/api/export-images" ? several : null;
    if (!handle) return false;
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
