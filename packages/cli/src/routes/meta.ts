import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { reply, type RouteFactory } from "./types.js";

/**
 * The project's name for the editor's breadcrumb (Ink v8): `package.json`'s `productName`, else its `name` without
 * an npm scope, else the folder's name; first letter upper-cased ("ledgerly" → "Ledgerly").
 */
export function projectName(root: string | undefined): string | undefined {
  if (!root) return undefined;
  let name = "";
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name?: unknown; productName?: unknown };
    name = typeof pkg.productName === "string" ? pkg.productName : typeof pkg.name === "string" ? pkg.name.replace(/^@[^/]+\//, "") : "";
  } catch {
    // no package.json
  }
  name = (name || basename(root)).trim();
  return name ? name[0]!.toUpperCase() + name.slice(1) : undefined;
}

/** `GET /api/health`, `/api/config` and (when the CLI provides it) `/api/setup` (#184). */
export const createMetaRoutes: RouteFactory = (ctx) => {
  const project = projectName(ctx.projectRoot);
  return (_req, res, path) => {
    if (path === "/api/health") return reply(res, { ok: true, appUrl: ctx.appUrl });
    if (path === "/api/config") return reply(res, { appUrl: ctx.appUrl, edit: ctx.editEnabled, ...(project ? { project } : {}) });
    if (path === "/api/setup" && ctx.setup) return reply(res, ctx.setup());
    return false;
  };
};
