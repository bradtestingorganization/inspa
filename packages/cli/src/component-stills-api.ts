/**
 * Component stills (#1607, DS-1's component half): `GET /api/components/:id/still?variant=<label>` → image/png.
 *
 * A still is the component alone in the app's component harness (the Vite plugin's single render,
 * `/__inspa/component?name&file&single=1&props`), with the variant's fixture props only (core `componentVariants`:
 * literals from its own types or its stories, never the app's call sites or data). It is taken through the same
 * capture path as frame snapshots (the canvas shots' `frames`: one shared headless browser, its concurrency cap and its
 * memory and disk caches), keyed by the hash of the component's file, so an untouched component is never shot twice.
 *
 * 404 `not-found` (no such component) or `no-variant`; 501 `no-harness` when the app serves no harness page (a Next app,
 * #1219; a Vite app with no plugin, or any app behind the proxy, #1887);
 * 502 when the shot fails (the app is stopped).
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { catalogueComponent, loadConfig, type CatalogueComponent, type CatalogueVariant } from "@inspa/core";
import { servesComponentHarness } from "./app-proxy.js";
import type { FrameShots, FrameShotSpec } from "./canvas-shot-api.js";
import { sendJson } from "./http.js";

const PREFIX = "/api/components/";
const SUFFIX = "/still";
/** The harness page (vite-plugin `HARNESS_PATH`). */
const HARNESS_PATH = "/__inspa/component";
/** A still's viewport, in CSS px: room for a card, small enough to shoot fast. */
export const STILL_WIDTH = 480;
export const STILL_HEIGHT = 320;

export interface ComponentStillsOptions {
  /** The project's folder; no stills without one. */
  root: string | undefined;
  /** The canvas shots' frame API (`createCanvasShotApi(...).frames`). */
  shots: FrameShots;
  /** Whether the app is opened through the local proxy, which serves no harness page (#1887). Default false. */
  proxied?: boolean;
}

/** The harness URL (route) that renders one variant: only the variant's fixture props go on it. */
export function stillRoute(c: Pick<CatalogueComponent, "name" | "file">, v: CatalogueVariant): string {
  const q = new URLSearchParams({ name: c.name, file: c.file, single: "1", props: JSON.stringify(v.props) });
  return `${HARNESS_PATH}?${q.toString()}`;
}

/** The frame-shot spec of one variant's still. */
export function stillSpec(c: Pick<CatalogueComponent, "name" | "file">, v: CatalogueVariant): FrameShotSpec {
  return { route: stillRoute(c, v), width: STILL_WIDTH, height: STILL_HEIGHT, theme: null, scheme: null };
}

/** The cache key of a component's stills: its file's content hash. */
export async function componentFileHash(root: string, file: string): Promise<string> {
  const text = await readFile(path.join(root, file)).catch(() => Buffer.alloc(0));
  return createHash("sha256").update(file).update("\0").update(text).digest("hex").slice(0, 24);
}

/** The route handler: true when it answered. */
export function createComponentStillsApi(opts: ComponentStillsOptions) {
  return (req: IncomingMessage, res: ServerResponse, urlPath: string): boolean => {
    if (!urlPath.startsWith(PREFIX) || !urlPath.endsWith(SUFFIX) || urlPath.length <= PREFIX.length + SUFFIX.length) return false;
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    const root = opts.root;
    if (!root) {
      sendJson(res, 404, { error: "no project root", reason: "not-found" });
      return true;
    }
    const id = urlPath.slice(PREFIX.length, -SUFFIX.length);
    const variantLabel = new URL(req.url ?? "/", "http://x").searchParams.get("variant");
    void (async () => {
      try {
        if (!servesComponentHarness(root, opts.proxied ?? false))
          return sendJson(res, 501, { error: "this app serves no component harness yet", reason: "no-harness" });
        const c = catalogueComponent(root, id, loadConfig(root));
        if (!c) return sendJson(res, 404, { error: `no component named ${JSON.stringify(id)}`, reason: "not-found" });
        const v = variantLabel === null ? c.variants[0] : c.variants.find((x) => x.label === variantLabel);
        if (!v) return sendJson(res, 404, { error: `${c.name} has no variant ${JSON.stringify(variantLabel)}`, reason: "no-variant" });
        const hash = await componentFileHash(root, c.file);
        const png = await opts.shots.take(stillSpec(c, v), `still:${hash}`);
        res.writeHead(200, {
          "content-type": "image/png",
          "cache-control": "no-cache",
          etag: `"${hash}-${createHash("sha1").update(v.label).digest("hex").slice(0, 8)}"`,
        });
        res.end(req.method === "HEAD" ? undefined : png);
      } catch (e) {
        if (!res.headersSent) sendJson(res, 502, { error: `couldn't render the still: ${(e as Error).message}`, reason: "render-failed" });
      }
    })();
    return true;
  };
}
