import { loadWorkspace } from "@inspa/core";
import { isRead, reply, type RouteFactory } from "./types.js";

/**
 * `GET /api/workspace` (canvas home view, #327): the screen layout in .inspa/workspace.json. The write,
 * `PUT /api/workspace` (and POST), is a command the router serves itself (command-routes.ts, #12).
 */
export const createWorkspaceRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if (path !== "/api/workspace") return false;
  const root = ctx.projectRoot;
  if (!root) return reply(res, { error: "no project root" }, 404);
  if (isRead(req)) {
    void loadWorkspace(root).then(
      (r) => reply(res, r),
      (e: Error) => reply(res, { error: e.message }, 500),
    );
    return true;
  }
  return reply(res, { error: "method not allowed" }, 405);
};
