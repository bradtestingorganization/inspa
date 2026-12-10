import { addScratchImageCommand } from "@inspa/protocol";
import { readScratchImage, saveScratchImage, SCRATCH_IMAGE_MAX } from "@inspa/core";
import { readJsonBody } from "../http.js";
import { isRead, reply, type RouteFactory } from "./types.js";

const PREFIX = "/api/scratch/images";

/** The most a store body is read: an 8 MB image in base64 (4/3 of it, with room) and the JSON around it. */
export const SCRATCH_IMAGE_BODY_MAX = Math.ceil(SCRATCH_IMAGE_MAX * 1.4) + 1000;

/** The route's refusal of a body without a `data` string (also the router's, through {@link SCRATCH_IMAGE_REFUSALS}). */
export const SCRATCH_IMAGE_DATA_REFUSAL = "Expected {data} with the image's bytes in base64.";

/** The `data` string of a store body, or undefined (a body that is no object has none). */
const dataOf = (body: unknown): unknown => (body && typeof body === "object" ? (body as { data?: unknown }).data : undefined);

/**
 * The router's command check refuses a store body in the route's words (#12): no `data` string is the route's 400
 * {@link SCRATCH_IMAGE_DATA_REFUSAL}. A `data` string the schema refuses (not plain base64, or over 8 MB) is left to
 * the route, which decodes it leniently and lets core say what is wrong with the image, as it always has.
 */
export const SCRATCH_IMAGE_REFUSALS: ReadonlyMap<string, (body: unknown) => { status: 400; body: { error: string } } | undefined> = new Map([
  [
    addScratchImageCommand.name,
    (body: unknown) => (typeof dataOf(body) === "string" ? undefined : { status: 400 as const, body: { error: SCRATCH_IMAGE_DATA_REFUSAL } }),
  ],
]);

/**
 * Reference images on the canvas's Scratch (Ink v8, ui-revamp §12.11), kept in `.inspa/scratch-images/`, never the
 * repo: `POST /api/scratch/images {data}` (base64) stores one and answers `{name}`; `GET /api/scratch/images/<name>`
 * serves it.
 */
export const createScratchImageRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if (path !== PREFIX && !path.startsWith("/api/scratch/images/")) return false;
  const root = ctx.projectRoot;
  if (!root) return reply(res, { error: "no project" }, 404);
  if (isRead(req) && path.startsWith("/api/scratch/images/")) {
    void readScratchImage(root, decodeURIComponent(path.slice(PREFIX.length + 1))).then((img) => {
      if (!img) return reply(res, { error: "no such image" }, 404);
      res.writeHead(200, {
        "content-type": img.type,
        "content-length": String(img.bytes.byteLength),
        "cache-control": "private, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      });
      res.end(req.method === "HEAD" ? undefined : img.bytes);
    });
    return true;
  }
  if (req.method !== "POST" || path !== PREFIX) return reply(res, { error: "method not allowed" }, 405);
  void readJsonBody(req, { maxBytes: SCRATCH_IMAGE_BODY_MAX, empty: {} })
    .then(async (body) => {
      const data = dataOf(body);
      if (typeof data !== "string") return reply(res, { error: SCRATCH_IMAGE_DATA_REFUSAL }, 400);
      return reply(res, { name: await saveScratchImage(root, Buffer.from(data, "base64")) }, 201);
    })
    .catch((e: unknown) => reply(res, { error: e instanceof Error ? e.message : "bad request" }, 400));
  return true;
};
