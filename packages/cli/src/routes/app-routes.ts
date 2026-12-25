import { readFileSync } from "node:fs";
import path from "node:path";
import { discoverRoutes, sharedSections, type RouteDiscovery, warmRouteScan } from "@inspa/core";
import { listPages } from "../static/handoff.js";
import { pageExamples } from "../stand-in/fill.js";
import { isStaticProject } from "../static/project.js";
import { isRead, reply, replyWith, type RouteFactory } from "./types.js";

/**
 * The pages of an HTML/CSS project (the HTML/CSS workflow docs page) as routes, one screen each on the canvas:
 * `index.html` is `/`, every other page is its own file (`/pricing.html`), named by its `<title>`.
 */
export function staticPageRoutes(root: string): RouteDiscovery {
  return {
    router: "file-routes",
    routes: listPages(root).map((file) => {
      let title = "";
      try {
        title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(readFileSync(path.join(root, file), "utf8"))?.[1]?.trim() ?? "";
      } catch {
        /* listed a moment ago; gone now */
      }
      const p = file === "index.html" ? "/" : `/${file}`;
      return { path: p, label: title || file, dynamic: false, source: "file" as const, file, line: 1 };
    }),
  };
}

/**
 * `GET /api/sections` (#1413, C07): an HTML/CSS project's shared sections (the partials pages include), each with
 * its file, the pages that use it and a "2 pages" / "5 uses" label, for Screens › Shared sections. Any other
 * project has none, so the group doesn't show.
 */
export const createSharedSectionsRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if (path !== "/api/sections" || !isRead(req)) return false;
  const root = ctx.projectRoot;
  if (!root || !isStaticProject(root)) return reply(res, { sections: [] });
  // Counted on the pages Screens shows (staticPageRoutes), so "2 pages" is two of the frames on the canvas.
  return replyWith(res, () => ({ sections: sharedSections(root, listPages(root)) }));
};

/**
 * The app's routes. #1285: the project's files are parsed in slices first (cached per file after that), so a cold scan
 * never holds the server up; a designer's first text lookup waits behind it otherwise.
 */
export async function appRoutes(root: string): Promise<RouteDiscovery> {
  if (isStaticProject(root)) return staticPageRoutes(root);
  await warmRouteScan(root);
  return discoverRoutes(root);
}

/** `GET /api/routes` (Pages tab, #264): the app's routes from its router config, file routes or nav links. */
export const createAppRoutesRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if (path !== "/api/routes" || !isRead(req)) return false;
  const root = ctx.projectRoot;
  if (!root) return reply(res, { router: "none", routes: [] });
  void appRoutes(root).then(
    async (found) => {
      const waiting = found.routes.filter((r) => r.dynamic && !r.path.includes("*")).map((r) => r.path);
      const examples = waiting.length ? await pageExamples(root, waiting) : {};
      return reply(res, { ...found, routes: found.routes.map((r) => (examples[r.path] ? { ...r, example: examples[r.path] } : r)) });
    },
    (e: unknown) => reply(res, { error: (e as Error).message }, 500),
  );
  return true;
};
