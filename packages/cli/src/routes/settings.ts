import { settingsBody } from "../command-routes.js";
import { isRead, reply, type RouteFactory } from "./types.js";

/**
 * `GET /api/settings` (#524): agent provider and models in .inspa/settings.json, read on every run. The write,
 * `PUT /api/settings` (and POST), is a command the router serves itself (command-routes.ts, #12).
 */
export const createSettingsRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if (path !== "/api/settings") return false;
  const root = ctx.projectRoot;
  if (!root) return reply(res, { error: "no project root" }, 404);
  if (isRead(req)) {
    try {
      return reply(res, settingsBody(root));
    } catch (e) {
      return reply(res, { error: (e as Error).message }, 500);
    }
  }
  return reply(res, { error: "method not allowed" }, 405);
};
