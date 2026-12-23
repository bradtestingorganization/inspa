import { readFileSync, statSync } from "node:fs";
import { resolveInsideRoot } from "@inspa/core";
import { isRead, query, reply, type RouteFactory } from "./types.js";

/** Source a page is made of. Settings and secrets (`.env`, JSON, YAML) are never served. */
const SOURCE = /\.(tsx?|jsx?|mjs|css|scss|less|html?|vue|svelte|astro)$/i;
const MAX_BYTES = 1024 * 1024;

/** `GET /api/file-source?file=`: one source file's text, for the Code tab. Inside the project only, never a dot folder or node_modules. */
export const createFileSourceRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if (path !== "/api/file-source" || !isRead(req)) return false;
  if (!ctx.projectRoot) return reply(res, { error: "no project root" }, 404);
  const file = (query(req).get("file") ?? "").replace(/\\/g, "/");
  if (!SOURCE.test(file) || file.split("/").some((p) => p.startsWith(".") || p === "node_modules"))
    return reply(res, { error: "Not a source file of this project." }, 400);
  try {
    const abs = resolveInsideRoot(ctx.projectRoot, file);
    if (statSync(abs).size > MAX_BYTES) return reply(res, { error: "This file is too long to show here." }, 413);
    return reply(res, { file, code: readFileSync(abs, "utf8") });
  } catch {
    return reply(res, { error: `Can't read ${file}.` }, 404);
  }
};
