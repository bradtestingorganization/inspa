import { componentCatalog, componentCatalogue, componentDetail, loadConfig, warmComponentScan } from "@inspa/core";
import { servesComponentHarness } from "../app-proxy.js";
import { isRead, reply, type RouteFactory } from "./types.js";

/**
 * `GET /api/components` (catalog) and `GET /api/components/:name` (detail) (#210).
 * The list also carries the catalogue (#1607: export, variants, Used on, still); stills are `component-stills-api.ts`. The catalog
 * says whether the app serves the component harness page (`harness`: the Vite plugin's; a Next
 * app has none yet, #1219), which is what a component node on the canvas draws (#1377). A Vite app with no plugin, or
 * any app behind the proxy, has none either (#1887: `servesComponentHarness`), so its Library shows no previews and its
 * components carry no `stillUrl`.
 */
export const createComponentsRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if ((path !== "/api/components" && !path.startsWith("/api/components/")) || !isRead(req)) return false;
  const root = ctx.projectRoot;
  if (!root) return reply(res, { error: "no project root" }, 404);
  // #1285: parse the project's files in slices first, so a cold scan never holds the server up (a designer's first
  // text lookup waits behind it otherwise); the catalog then reads the warm cache.
  void warmComponentScan(root).then(() => {
    try {
      if (path === "/api/components") {
        const config = loadConfig(root);
        const harness = servesComponentHarness(root, ctx.appProxied ?? false);
        // The catalogue (#1607): each component also carries its export, variants, Used on and still.
        const catalogue = new Map(componentCatalogue(root, config).map((c) => [`${c.file}#${c.name}`, c]));
        const components = componentCatalog(root, config).map((c) => {
          const k = catalogue.get(`${c.file}#${c.name}`);
          if (!k) return c;
          const required = new Map(k.props.map((p) => [p.name, p.required]));
          return {
            ...c,
            props: c.props.map((p) => ({ ...p, required: required.get(p.name) ?? false })),
            exportName: k.exportName,
            variants: k.variants,
            usedOn: k.usedOn,
            ...(harness && k.stillUrl ? { stillUrl: k.stillUrl } : {}),
          };
        });
        return reply(res, { components, harness });
      }
      const name = path.slice("/api/components/".length);
      const detail = componentDetail(root, name, loadConfig(root));
      return detail ? reply(res, detail) : reply(res, { error: `no component named ${JSON.stringify(name)}` }, 404);
    } catch (e) {
      return reply(res, { error: (e as Error).message }, 500);
    }
  });
  return true;
};
