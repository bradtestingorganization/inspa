import type { IncomingMessage } from "node:http";
import { loadWorkspace, saveWorkspace } from "@inspa/core";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody } from "../http.js";
import { isRead, reply, type RouteFactory } from "./types.js";

/** `PUT /api/workspace { schemaVersion, screens }` (#327): save the canvas layout. → `{ workspace }`. */
async function putWorkspace(req: IncomingMessage, projectRoot: string): Promise<[number, unknown]> {
  let body: unknown;
  try {
    body = await readJsonBody(req, { maxBytes: 1_000_000, empty: {} });
  } catch (e) {
    return [bodyErrorStatus(e), { error: e instanceof BodyTooLargeError ? "Request body too large" : "Body must be a JSON object" }];
  }
  try {
    return [200, { workspace: await saveWorkspace(projectRoot, body) }];
  } catch (e) {
    return [400, { error: (e as Error).message }];
  }
}

/** `GET`/`PUT /api/workspace` (canvas home view, #327): the screen layout in .inspa/workspace.json. */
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
  if (req.method === "PUT" || req.method === "POST") {
    void putWorkspace(req, root).then(([status, body]) => reply(res, body, status));
    return true;
  }
  return reply(res, { error: "method not allowed" }, 405);
};
