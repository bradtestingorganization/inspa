import { cloudStatus, type CloudDeps } from "../cloud-auth.js";
import { isRead, reply, type RouteFactory } from "./types.js";

/** One Cloud answer is reused this long, so opening the Share menu never waits on the network twice in a row. */
const CACHE_MS = 60_000;

/**
 * `GET /api/cloud` (Ink v8): whether this computer is signed in to Inspa Cloud (`inspa login`), as whom, and the
 * account's workspaces, for the editor's Share menu and the "you" avatar. The token stays on the server.
 */
export const createCloudRoutes = (deps: CloudDeps = {}): RouteFactory => () => {
  let cached: { at: number; body: unknown } | null = null;
  return (req, res, path) => {
    if (path !== "/api/cloud") return false;
    if (!isRead(req)) return reply(res, { error: "method not allowed" }, 405);
    if (cached && Date.now() - cached.at < CACHE_MS && !/[?&]fresh=1/.test(req.url ?? "")) return reply(res, cached.body);
    void cloudStatus(deps).then((body) => {
      cached = { at: Date.now(), body };
      reply(res, body);
    });
    return true;
  };
};
