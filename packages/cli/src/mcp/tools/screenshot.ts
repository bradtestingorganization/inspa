/**
 * MCP tool `screenshot`: a PNG of the local dev server (the viewport, or one element by its
 * `data-inspa-src`), so an agent that just changed UI code can see the result (#590).
 * Uses the same screenshot browser as handoffs (`sharedScreenshotBrowser()`); the browser is
 * injectable so unit tests never launch Chromium. No MCP SDK import.
 *
 * In the master doc's set (#143): its input schema comes from `@inspa/protocol`.
 */
import { elementLocation, SCREENSHOT_BROWSER_FIX, sharedScreenshotBrowser, shortError, srcSelector } from "@inspa/core";
import { pngSize } from "../../export-image-api.js";
import { inspaHere } from "../../inspa-command.js";
import { readServerInfo } from "../../selection-api.js";
import { protocolTool } from "../protocol-tool.js";
import { clip, QUOTE_MAX, quote } from "../quote.js";
import type { McpTool, McpToolResult } from "../types.js";

/** The slice of a Playwright `Locator` this tool uses. */
export interface ShotLocator {
  waitFor(opts: { state: "visible"; timeout: number }): Promise<void>;
  screenshot(opts: { type: "png"; animations: "disabled" }): Promise<Uint8Array>;
}
/** The slice of a Playwright `Page` this tool uses. */
export interface ShotPage {
  goto(url: string, opts: { waitUntil: "load"; timeout: number }): Promise<unknown>;
  waitForLoadState(state: "networkidle", opts: { timeout: number }): Promise<void>;
  locator(selector: string): { first(): ShotLocator };
  screenshot(opts: { type: "png"; animations: "disabled" }): Promise<Uint8Array>;
}
/** The slice of a Playwright `Browser` this tool uses. */
export interface ShotBrowser {
  newContext(opts: { viewport: { width: number; height: number }; colorScheme?: "light" | "dark" }): Promise<{ newPage(): Promise<ShotPage> }>;
  close(): Promise<void>;
}
export interface ScreenshotToolDeps {
  /** Open a browser (the caller closes it). Rejects when none is available. */
  launch(): Promise<ShotBrowser>;
  /** How long to wait for the `src` element to become visible (default 5 s). */
  elementTimeoutMs?: number;
  /** Page load timeout (default 30 s). */
  navigationTimeoutMs?: number;
}

export const DEFAULT_WIDTH = 1280;
export const DEFAULT_HEIGHT = 800;
const MIN_SIDE = 50;
const MAX_SIDE = 4000;
/** Most entries in `widths`. */
export const MAX_WIDTHS = 4;
/** Most images one call returns (widths x schemes). */
export const MAX_IMAGES = 6;
type Scheme = "light" | "dark";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const error = (text: string): McpToolResult => ({ isError: true, content: [{ type: "text", text }] });

export const notFoundMessage = (src: string) => `No element with data-inspa-src=${quote(src)} on that page; is the Inspa plugin enabled?`;

/** Parse and check `url`: http(s) on localhost / 127.0.0.1 / [::1] only. Returns the URL or an error message. */
export function localUrl(raw: unknown): URL | string {
  if (typeof raw !== "string" || raw.trim() === "") return '`url` must be the dev server URL, e.g. "http://localhost:5173/".';
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return `\`url\` is not a valid URL: ${quote(raw)}`;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return `\`url\` must be http or https, not ${quote(u.protocol)}`;
  if (!LOCAL_HOSTS.has(u.hostname)) {
    return `Refusing ${quote(u.hostname)}: this tool only screenshots the local dev server (localhost, 127.0.0.1 or [::1]).`;
  }
  return u;
}

/**
 * The page a tool opens: `raw`, else the designer's running app; undefined when neither is there. Inspa's own window
 * is served at another address than the app, so a `raw` on that address (it is what other tools used to report)
 * means the same page of the app, never a picture of Inspa itself.
 */
export function appPage(root: string, raw: unknown): URL | string | undefined {
  const info = readServerInfo(root);
  if (raw === undefined || raw === null) return info ? localUrl(info.appUrl ?? info.url) : undefined;
  // A path alone is a page of the app.
  const path = typeof raw === "string" && /^\/(?!\/)/.test(raw.trim()) ? raw.trim() : undefined;
  if (path && !info) return undefined;
  const page = localUrl(path ? new URL(path, info!.appUrl ?? info!.url).href : raw);
  if (typeof page === "string" || !info?.appUrl) return page;
  const own = localUrl(info.url);
  if (typeof own === "string" || own.port !== page.port) return page;
  return localUrl(new URL(page.pathname + page.search + page.hash, info.appUrl).href);
}

function side(v: unknown, name: string, fallback: number): number | string {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "number" || !Number.isFinite(v) || v < MIN_SIDE || v > MAX_SIDE) {
    return `\`${name}\` must be a number between ${MIN_SIDE} and ${MAX_SIDE}.`;
  }
  return Math.round(v);
}

/** Validate `widths` (1-4 entries, each like `width`). Returns the rounded list or an error message. */
function widthList(v: unknown): number[] | string {
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_WIDTHS) {
    return `\`widths\` must be an array of 1 to ${MAX_WIDTHS} widths, e.g. [375, 1280].`;
  }
  const out: number[] = [];
  for (const w of v) {
    const n = side(w, "widths", DEFAULT_WIDTH);
    if (typeof n === "string" || w === undefined || w === null) {
      return `Each entry in \`widths\` must be a number between ${MIN_SIDE} and ${MAX_SIDE}.`;
    }
    out.push(n);
  }
  return out;
}

function schemeList(v: unknown): Scheme[] | string {
  if (v === undefined || v === null || v === "light") return ["light"];
  if (v === "dark") return ["dark"];
  if (v === "both") return ["light", "dark"];
  return '`colorScheme` must be "light", "dark" or "both".';
}

/** Thrown by {@link shootOnce} when the `src` element never becomes visible. */
export class ElementMissing extends Error {}

export interface ShootOptions {
  url: string;
  /** data-inspa-src of one element; omitted = the viewport. */
  src?: string;
  width: number;
  height: number;
  colorScheme?: Scheme;
  elementTimeoutMs: number;
  navigationTimeoutMs: number;
}

/** One PNG of `url` (or of its `src` element) in a fresh context of `browser`. Shared with `compare_with_main`. */
export async function shootOnce(browser: ShotBrowser, o: ShootOptions): Promise<Uint8Array> {
  const context = await browser.newContext({ viewport: { width: o.width, height: o.height }, colorScheme: o.colorScheme ?? "light" });
  const page = await context.newPage();
  await page.goto(o.url, { waitUntil: "load", timeout: o.navigationTimeoutMs });
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  if (o.src === undefined) return page.screenshot({ type: "png", animations: "disabled" });
  const el = page.locator(srcSelector(o.src)).first();
  try {
    await el.waitFor({ state: "visible", timeout: o.elementTimeoutMs });
  } catch {
    throw new ElementMissing(notFoundMessage(o.src));
  }
  return el.screenshot({ type: "png", animations: "disabled" });
}

export function createScreenshotTool(deps: ScreenshotToolDeps): McpTool {
  const elementTimeoutMs = deps.elementTimeoutMs ?? 5_000;
  const navigationTimeoutMs = deps.navigationTimeoutMs ?? 30_000;
  return protocolTool({
    name: "screenshot",
    description:
      "Screenshot the app as a PNG, so you can see the UI you just changed. `url` defaults to the app open in Inspa and must be local. " +
      "Pass `src` (a data-inspa-src value, file:line:col) to capture just that element, else the viewport is captured. " +
      "Before saying a UI change is done, check it at phone and desktop widths in light and dark mode in ONE call: " +
      '`widths: [375, 1280], colorScheme: "both"` returns one labelled image per width and scheme (at most 6 images).',
    async run(args, ctx) {
      const url = appPage(ctx.root, args?.url);
      if (url === undefined) return error(`Inspa isn't running here and no \`url\` was given: run \`${inspaHere()}\`, or pass the dev server \`url\`.`);
      if (typeof url === "string") return error(url);
      const src = args?.src;
      if (src !== undefined && (typeof src !== "string" || src.trim() === "")) {
        return error('`src` must be a data-inspa-src value, e.g. "src/App.tsx:12:5".');
      }
      if (args?.width !== undefined && args?.widths !== undefined) {
        return error("Pass either `width` or `widths`, not both.");
      }
      const multi = args?.widths !== undefined || args?.colorScheme !== undefined;
      let widths: number[];
      if (args?.widths !== undefined) {
        const ws = widthList(args.widths);
        if (typeof ws === "string") return error(ws);
        widths = ws;
      } else {
        const width = side(args?.width, "width", DEFAULT_WIDTH);
        if (typeof width === "string") return error(width);
        widths = [width];
      }
      const height = side(args?.height, "height", DEFAULT_HEIGHT);
      if (typeof height === "string") return error(height);
      const schemes = schemeList(args?.colorScheme);
      if (typeof schemes === "string") return error(schemes);
      const total = widths.length * schemes.length;
      if (total > MAX_IMAGES) {
        return error(
          `That asks for ${total} images (${widths.length} widths x ${schemes.length} schemes); the limit is ${MAX_IMAGES} per call. ` +
            "Use fewer widths, or split light and dark into two calls.",
        );
      }
      const srcValue = src === undefined ? undefined : elementLocation(ctx.root, src.trim());

      let browser: ShotBrowser;
      try {
        browser = await deps.launch();
      } catch (e) {
        return error(`No screenshot browser available (${clip(shortError(e))}). ${SCREENSHOT_BROWSER_FIX}`);
      }
      const shots: { width: number; scheme: Scheme; png: Uint8Array }[] = [];
      try {
        for (const width of widths) {
          for (const scheme of schemes) {
            const png = await shootOnce(browser, {
              url: url.href,
              ...(srcValue === undefined ? {} : { src: srcValue }),
              width,
              height,
              colorScheme: scheme,
              elementTimeoutMs,
              navigationTimeoutMs,
            });
            shots.push({ width, scheme, png });
          }
        }
      } catch (e) {
        if (e instanceof ElementMissing) return error(e.message);
        return error(`Couldn't screenshot ${quote(url.href)}: ${clip(shortError(e))}. Is the dev server running?`);
      } finally {
        await browser.close().catch(() => undefined);
      }
      const dimsOf = (png: Uint8Array) => {
        const size = pngSize(png);
        return size ? `${size.width}x${size.height}` : "unknown size";
      };
      const image = (png: Uint8Array) => ({ type: "image" as const, data: Buffer.from(png).toString("base64"), mimeType: "image/png" });

      const first = shots[0];
      if (!multi && first) {
        // Single-width, light-only call: the original output shape (#590), unchanged.
        const { width, png } = first;
        const what = srcValue === undefined ? `viewport ${width}x${height}` : `element ${quote(srcValue)}`;
        return {
          content: [image(png), { type: "text", text: `Screenshot of ${clip(url.href, QUOTE_MAX)} (${what}), PNG ${dimsOf(png)}.` }],
        };
      }
      const what = srcValue === undefined ? `viewport height ${height}` : `element ${quote(srcValue)}`;
      const content: McpToolResult["content"] = [{ type: "text", text: `${shots.length} screenshot(s) of ${clip(url.href, QUOTE_MAX)} (${what}):` }];
      for (const shot of shots) {
        content.push({ type: "text", text: `width ${shot.width}, ${shot.scheme}: ${dimsOf(shot.png)}` });
        content.push(image(shot.png));
      }
      return { content };
    },
  });
}

export const tool: McpTool = createScreenshotTool({
  launch: () => sharedScreenshotBrowser().launch() as unknown as Promise<ShotBrowser>,
});
