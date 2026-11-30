import { discoverConnectors } from "@inspa/core";
import { isStaticProject } from "../static/project.js";
import { isRead, reply, replyWith, type RouteFactory } from "./types.js";

/**
 * `GET /api/connectors` (FR-12, master doc › E05): the links and redirects in the app's code, for the editor's
 * connectors between frames. Recomputed on every call (nothing stored). Empty with no project root, and for an
 * HTML/CSS project, whose pages link with plain `<a href>` in HTML that this reader doesn't parse.
 */
export const createConnectorsRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if (path !== "/api/connectors" || !isRead(req)) return false;
  const root = ctx.projectRoot;
  if (!root || isStaticProject(root)) return reply(res, { connectors: [] });
  return replyWith(res, () => discoverConnectors(root));
};
