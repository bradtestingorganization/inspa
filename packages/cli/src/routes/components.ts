import { componentCatalog, componentDetail, isNextProject, loadConfig, warmComponentScan } from "@inspa/core";
import { isRead, reply, type RouteFactory } from "./types.js";

/**
 * `GET /api/components` (catalog) and `GET /api/components/:name` (detail) (#210). The catalog
 * says whether the app serves the component harness page (`harness`: the Vite plugin's; a Next
 * app has none yet, #1219), which is what a component node on the canvas draws (#1377).
 */
export const createComponentsRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if ((path !== "/api/components" && !path.startsWith("/api/components/")) || !isRead(req)) return false;
  const root = ctx.projectRoot;
  if (!root) return reply(res, { error: "no project root" }, 404);
  // #1285: parse the project's files in slices first, so a cold scan never holds the server up (a designer's first
  // text lookup waits behind it otherwise); the catalog then reads the warm cache.
  void warmComponentScan(root).then(() => {
    try {
      if (path === "/api/components") return reply(res, { components: componentCatalog(root, loadConfig(root)), harness: !isNextProject(root) });
      const name = path.slice("/api/components/".length);
      const detail = componentDetail(root, name, loadConfig(root));
      return detail ? reply(res, detail) : reply(res, { error: `no component named ${JSON.stringify(name)}` }, 404);
    } catch (e) {
      return reply(res, { error: (e as Error).message }, 500);
    }
  });
  return true;
};
