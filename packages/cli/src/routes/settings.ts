import type { IncomingMessage } from "node:http";
import { PROVIDER_CATALOG, readSettings, resolveAgentSettings, writeSettings } from "@inspa/core";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody } from "../http.js";
import { isRead, reply, type RouteFactory } from "./types.js";

/** Agent settings (#524): what is saved, what each run actually uses (env wins), and the provider/model lists. */
function settingsBody(projectRoot: string) {
  return { settings: readSettings(projectRoot), resolved: resolveAgentSettings(projectRoot), providers: PROVIDER_CATALOG };
}

/**
 * `PUT /api/settings { provider?, model?, optionsModel?, planModel?, costCaps? }` (#524): merge and save; `""`/`null`
 * resets a field. `costCaps` (#314, C10) merges per agent: `{ claude: 5 }` sets one, `{ claude: null }` removes it.
 */
async function putSettings(req: IncomingMessage, projectRoot: string): Promise<[number, unknown]> {
  let body: unknown;
  try {
    body = await readJsonBody(req, { maxBytes: 100_000, empty: {} });
  } catch (e) {
    return [bodyErrorStatus(e), { error: e instanceof BodyTooLargeError ? "Request body too large" : "Body must be a JSON object" }];
  }
  try {
    await writeSettings(projectRoot, body);
    return [200, settingsBody(projectRoot)];
  } catch (e) {
    return [400, { error: (e as Error).message }];
  }
}

/** `GET`/`PUT /api/settings` (#524): agent provider and models in .inspa/settings.json, read on every run. */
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
  if (req.method === "PUT" || req.method === "POST") {
    void putSettings(req, root).then(([status, body]) => reply(res, body, status));
    return true;
  }
  return reply(res, { error: "method not allowed" }, 405);
};
