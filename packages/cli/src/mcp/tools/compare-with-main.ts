/**
 * MCP tool `compare_with_main` (#1221): a before/after pair of one route (or one element) — the
 * app from the base branch next to the working tree — so an agent that changed UI can check it
 * against what shipped, and hand the pair on as evidence.
 *
 * The "before" side is a compare base ({@link createCompareBase}, #303): when the designer's
 * Compare view already runs one (GET `/api/compare-main` on the running Inspa server) it is
 * reused and left running; otherwise this tool starts its own (worktree `mcp-compare-base`, so it
 * never touches the designer's `compare-base`) and stops it before returning. The "after" side is
 * the running Inspa app (`.inspa/server.json`) or `url`. Screenshots go through the screenshot
 * tool's {@link shootOnce}; both the dev-server starter and the shot function are injectable, so
 * unit tests need neither a real dev server nor a browser. No MCP SDK import.
 */
import { inflateSync } from "node:zlib";
import {
  createCompareBase,
  elementLocation,
  sharedScreenshotBrowser,
  shortError,
  SCREENSHOT_BROWSER_FIX,
  type CompareBase,
  type DevServerStarter,
} from "@inspa/core";
import { readServerInfo } from "../../selection-api.js";
import type { McpTool, McpToolResult } from "../types.js";
import { appPage, DEFAULT_HEIGHT, DEFAULT_WIDTH, ElementMissing, shootOnce, type ShotBrowser } from "./screenshot.js";
import { inspaHere } from "../../inspa-command.js";

export const NOT_RUNNING = `Inspa isn't running here, so there is no working-tree app to compare: run \`${inspaHere()}\` (or pass \`url\`, your local dev server).`;
/** Worktree name for bases this tool starts itself (the designer's is `compare-base`). */
export const MCP_BASE_NAME = "mcp-compare-base";
export const DEFAULT_TIMEOUT_MS = 180_000;

export interface ShotRequest {
  url: string;
  src?: string;
  width: number;
  height: number;
}
/** A base the designer already runs (from the Inspa server), reused as-is. */
export interface RunningBase {
  url: string;
  ref: string;
  resolvedRef?: string;
  commit: string;
}

export interface CompareToolDeps {
  /** One PNG; rejects with {@link ElementMissing} when `src` isn't on the page. */
  shoot?(req: ShotRequest): Promise<Uint8Array>;
  /** Starts the base app's dev server (default `npm run dev`, like Compare with main). */
  startDevServer?: DevServerStarter;
  /** The designer's running base, if any (default: GET /api/compare-main on the Inspa server). */
  runningBase?(root: string): Promise<RunningBase | undefined>;
  /** URL of the working-tree app when `url` isn't passed (default: `.inspa/server.json`). */
  currentUrl?(root: string): string | undefined;
  /** Overall limit for one call (default 3 min). */
  timeoutMs?: number;
}

const error = (text: string): McpToolResult => ({ isError: true, content: [{ type: "text", text }] });

/** Default shot: one shared screenshot browser launch per shot (closed after). */
async function defaultShoot(req: ShotRequest): Promise<Uint8Array> {
  let browser: ShotBrowser;
  try {
    browser = (await sharedScreenshotBrowser().launch()) as unknown as ShotBrowser;
  } catch (e) {
    throw new Error(`No screenshot browser available (${shortError(e)}). ${SCREENSHOT_BROWSER_FIX}`, { cause: e });
  }
  try {
    return await shootOnce(browser, {
      url: req.url,
      ...(req.src === undefined ? {} : { src: req.src }),
      width: req.width,
      height: req.height,
      elementTimeoutMs: 5_000,
      navigationTimeoutMs: 30_000,
    });
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** The base the designer's Compare view is running, read from the Inspa server. */
async function defaultRunningBase(root: string): Promise<RunningBase | undefined> {
  const info = readServerInfo(root);
  if (!info) return undefined;
  try {
    const res = await fetch(new URL("/api/compare-main", info.url), { signal: AbortSignal.timeout(3000) });
    const body = (await res.json()) as Record<string, unknown>;
    if (body["state"] !== "ready" || typeof body["url"] !== "string" || typeof body["commit"] !== "string") return undefined;
    return {
      url: body["url"],
      commit: body["commit"],
      ref: typeof body["ref"] === "string" ? body["ref"] : "main",
      ...(typeof body["resolvedRef"] === "string" ? { resolvedRef: body["resolvedRef"] } : {}),
    };
  } catch {
    return undefined;
  }
}

/** `route` resolved against `base` (keeps only path, query and hash from `route`). */
export function routeUrl(base: string, route: string): string {
  const u = new URL(base);
  const r = new URL(route, "http://x");
  u.pathname = r.pathname;
  u.search = r.search;
  u.hash = r.hash;
  return u.href;
}

/** RGBA pixels of an 8-bit, non-interlaced truecolor / truecolor+alpha / gray PNG, else null. */
export function decodePng(buf: Uint8Array): { width: number; height: number; rgba: Uint8Array } | null {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (b.length < 33 || b.readUInt32BE(0) !== 0x89504e47) return null;
  let off = 8;
  let width = 0,
    height = 0,
    depth = 0,
    colorType = 0,
    interlace = 0;
  const idat: Buffer[] = [];
  while (off + 8 <= b.length) {
    const len = b.readUInt32BE(off);
    const type = b.toString("latin1", off + 4, off + 8);
    const data = b.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8]!;
      colorType = data[9]!;
      interlace = data[12]!;
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    off += 12 + len;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : colorType === 4 ? 2 : 0;
  if (!width || !height || depth !== 8 || interlace !== 0 || channels === 0) return null;
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idat));
  } catch {
    return null;
  }
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) return null;
  const px = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[row + x - channels]! : 0;
      const up = y > 0 ? px[row - stride + x]! : 0;
      const c = x >= channels && y > 0 ? px[row - stride + x - channels]! : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = up;
      else if (filter === 3) pred = (a + up) >> 1;
      else if (filter === 4) {
        const p = a + up - c,
          pa = Math.abs(p - a),
          pb = Math.abs(p - up),
          pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
      } else if (filter !== 0) return null;
      px[row + x] = (line[x]! + pred) & 0xff;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = i * channels;
    const gray = channels <= 2;
    rgba[i * 4] = px[s]!;
    rgba[i * 4 + 1] = gray ? px[s]! : px[s + 1]!;
    rgba[i * 4 + 2] = gray ? px[s]! : px[s + 2]!;
    rgba[i * 4 + 3] = channels === 4 ? px[s + 3]! : channels === 2 ? px[s + 1]! : 255;
  }
  return { width, height, rgba };
}

/**
 * Share of pixels that differ between two PNGs, over the larger of the two sizes (pixels outside
 * the overlap count as changed). Null when either PNG can't be decoded.
 */
export function changedPixels(a: Uint8Array, b: Uint8Array): { changed: number; total: number; ratio: number } | null {
  const pa = decodePng(a),
    pb = decodePng(b);
  if (!pa || !pb) return null;
  const w = Math.max(pa.width, pb.width),
    h = Math.max(pa.height, pb.height);
  const total = w * h;
  let same = 0;
  for (let y = 0; y < Math.min(pa.height, pb.height); y++) {
    for (let x = 0; x < Math.min(pa.width, pb.width); x++) {
      const ia = (y * pa.width + x) * 4,
        ib = (y * pb.width + x) * 4;
      if (pa.rgba[ia] === pb.rgba[ib] && pa.rgba[ia + 1] === pb.rgba[ib + 1] && pa.rgba[ia + 2] === pb.rgba[ib + 2] && pa.rgba[ia + 3] === pb.rgba[ib + 3])
        same++;
    }
  }
  const changed = total - same;
  return { changed, total, ratio: total ? changed / total : 0 };
}

const image = (png: Uint8Array) => ({ type: "image" as const, data: Buffer.from(png).toString("base64"), mimeType: "image/png" });

export function createCompareWithMainTool(deps: CompareToolDeps = {}): McpTool {
  const shoot = deps.shoot ?? defaultShoot;
  const runningBase = deps.runningBase ?? defaultRunningBase;
  const currentUrl =
    deps.currentUrl ??
    ((root: string) => {
      const info = readServerInfo(root);
      return info?.appUrl ?? info?.url;
    });
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    name: "compare_with_main",
    description:
      "Before/after screenshots of one route (or one element) against the base branch: the app as it is on `main` " +
      "(or `ref`) next to the working tree, plus the share of changed pixels. Use it to check a UI change against what " +
      "shipped. Reuses the designer's running Compare with main base, else starts one and stops it when done.",
    inputSchema: {
      type: "object",
      properties: {
        route: { type: "string", description: 'Route to open on both apps, e.g. "/settings" (default "/").' },
        src: { type: "string", description: "Optional data-inspa-src value (file:line:col) of the element to capture." },
        width: { type: "number", description: `Viewport width in px (default ${DEFAULT_WIDTH}).` },
        ref: { type: "string", description: 'Branch to compare with (default: inspa.config.json "baseBranch", else main).' },
        url: { type: "string", description: "Working-tree dev server (localhost). Default: the running Inspa app from .inspa/server.json." },
      },
      additionalProperties: false,
    },
    async run(args, ctx) {
      const route = args?.route ?? "/";
      if (typeof route !== "string" || !route.startsWith("/")) return error('`route` must be a path starting with "/", e.g. "/settings".');
      const src = args?.src;
      if (src !== undefined && (typeof src !== "string" || src.trim() === "")) {
        return error('`src` must be a data-inspa-src value, e.g. "src/App.tsx:12:5".');
      }
      const srcValue = typeof src === "string" ? elementLocation(ctx.root, src.trim()) : undefined;
      const w = args?.width;
      if (w !== undefined && (typeof w !== "number" || !Number.isFinite(w) || w < 50 || w > 4000)) {
        return error("`width` must be a number between 50 and 4000.");
      }
      const width = typeof w === "number" ? Math.round(w) : DEFAULT_WIDTH;
      const ref = args?.ref;
      if (ref !== undefined && (typeof ref !== "string" || ref.trim() === "" || ref.trim().startsWith("-"))) {
        return error('`ref` must be a branch name, e.g. "main".');
      }
      const refValue = typeof ref === "string" ? ref.trim() : undefined;
      const rawCurrent = args?.url ?? currentUrl(ctx.root);
      if (rawCurrent === undefined) return error(NOT_RUNNING);
      const current = appPage(ctx.root, rawCurrent) ?? NOT_RUNNING;
      if (typeof current === "string") return error(current);

      let own: CompareBase | undefined;
      /** Set when the call returns (incl. on timeout): a late step must not start a base nobody stops. */
      let finished = false;
      let timedOut = false;
      let timer: NodeJS.Timeout | undefined;
      const work = (async (): Promise<McpToolResult> => {
        let baseUrl: string, label: string;
        const running = await runningBase(ctx.root);
        if (running && (!refValue || refValue === running.ref || refValue === running.resolvedRef)) {
          baseUrl = running.url;
          label = `${running.ref}@${running.commit.slice(0, 7)}`;
        } else {
          if (finished) return error("compare_with_main timed out.");
          own = createCompareBase({
            root: ctx.root,
            name: MCP_BASE_NAME,
            ...(refValue ? { ref: refValue } : {}),
            ...(deps.startDevServer ? { startDevServer: deps.startDevServer } : {}),
          });
          const info = await own.start();
          baseUrl = info.url;
          label = `${info.ref}@${info.commit.slice(0, 7)}`;
        }

        const req = (url: string, withSrc: boolean): ShotRequest => ({
          url: routeUrl(url, route),
          ...(withSrc && srcValue !== undefined ? { src: srcValue } : {}),
          width,
          height: DEFAULT_HEIGHT,
        });
        let after: Uint8Array;
        try {
          after = await shoot(req(current.href, true));
        } catch (e) {
          if (e instanceof ElementMissing) return error(`${e.message} (working tree, ${routeUrl(current.href, route)})`);
          throw new Error(`Couldn't screenshot the working tree at ${routeUrl(current.href, route)}: ${shortError(e)}`, { cause: e });
        }
        let before: Uint8Array;
        let newElement = false;
        try {
          before = await shoot(req(baseUrl, true));
        } catch (e) {
          if (!(e instanceof ElementMissing) || srcValue === undefined) {
            throw new Error(`Couldn't screenshot ${label} at ${routeUrl(baseUrl, route)}: ${shortError(e)}`, { cause: e });
          }
          newElement = true;
          before = await shoot(req(baseUrl, false));
        }

        const what = srcValue === undefined ? `${route} at width ${width}` : `element ${JSON.stringify(srcValue)} on ${route} at width ${width}`;
        let summary: string;
        if (newElement) {
          summary = `The element ${JSON.stringify(srcValue)} doesn't exist on ${label} (new element): the ${label} image is the whole page at ${route}. No pixel ratio.`;
        } else {
          const diff = changedPixels(before, after);
          summary = diff
            ? `Changed pixels: ${(diff.ratio * 100).toFixed(2)}% (${diff.changed} of ${diff.total}).`
            : "Changed pixels: couldn't decode the PNGs to compare.";
        }
        return {
          content: [
            { type: "text", text: `Compare ${what}: ${label} vs working tree.` },
            { type: "text", text: `${label} (before)` },
            image(before),
            { type: "text", text: "working tree (after)" },
            image(after),
            { type: "text", text: summary },
          ],
        };
      })();

      const timeout = new Promise<McpToolResult>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve(error(`compare_with_main timed out after ${Math.round(timeoutMs / 1000)} s (the base dev server or a screenshot took too long).`));
        }, timeoutMs);
      });
      try {
        return await Promise.race([work.catch((e: unknown) => error(e instanceof Error ? e.message : String(e))), timeout]);
      } finally {
        finished = true;
        clearTimeout(timer);
        // After a timeout the start may still hang: stop() then finishes once it settles, in the background.
        const stopping = (own as CompareBase | undefined)?.stop();
        if (timedOut) stopping?.catch(() => undefined);
        else await stopping;
      }
    },
  };
}

export const tool: McpTool = createCompareWithMainTool();
