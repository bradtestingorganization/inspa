import { readScratchImage, saveScratchImage, SCRATCH_IMAGE_MAX } from "@inspa/core";
import { readJsonBody } from "../http.js";
import { isRead, reply, type RouteFactory } from "./types.js";

const PREFIX = "/api/scratch/images";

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
      res.writeHead(200, { "content-type": img.type, "content-length": String(img.bytes.byteLength), "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" });
      res.end(req.method === "HEAD" ? undefined : img.bytes);
    });
    return true;
  }
  if (req.method !== "POST" || path !== PREFIX) return reply(res, { error: "method not allowed" }, 405);
  void readJsonBody(req, { maxBytes: Math.ceil(SCRATCH_IMAGE_MAX * 1.4) + 1000, empty: {} })
    .then(async (body) => {
      const data = (body as { data?: unknown }).data;
      if (typeof data !== "string") return reply(res, { error: "Expected {data} with the image's bytes in base64." }, 400);
      return reply(res, { name: await saveScratchImage(root, Buffer.from(data, "base64")) }, 201);
    })
    .catch((e: unknown) => reply(res, { error: e instanceof Error ? e.message : "bad request" }, 400));
  return true;
};
