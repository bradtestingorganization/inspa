import { ClientWorkspaceError, clientWorkspacesBody, setCurrentClientWorkspace } from "@inspa/core";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody } from "../http.js";
import { isRead, reply, type RouteFactory } from "./types.js";

/**
 * Client workspaces (#1014, master doc › PANEL-Actions › P2-4; contract: #278's 29 Nov comment):
 *  - `GET /api/workspaces` → `{ current, workspaces: [{ id, name, provider?, model?, rulesSummary? }] }`. 200 with an
 *    empty list when the user has none (#1156: never a 404). Never a key or a cloud account.
 *  - `POST /api/workspaces/current { id | null }` → the same body after the change; an unknown id is 400 `{ error }`.
 * The workspaces live per user, outside the repo (core `client-workspaces.ts`); every run under one uses its provider,
 * model, house rules and cloud account, and `GET /api/settings` `resolved` reports them.
 */
export const createClientWorkspacesRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if (path !== "/api/workspaces" && path !== "/api/workspaces/current") return false;
  const root = ctx.projectRoot;
  if (!root) return reply(res, { error: "no project root" }, 404);
  if (path === "/api/workspaces") {
    if (!isRead(req)) return reply(res, { error: "method not allowed" }, 405);
    try {
      return reply(res, clientWorkspacesBody(root));
    } catch (e) {
      return reply(res, { error: (e as Error).message }, 500);
    }
  }
  if (req.method !== "POST" && req.method !== "PUT") return reply(res, { error: "method not allowed" }, 405);
  void readJsonBody(req, { maxBytes: 10_000 })
    .then(
      async (v) => {
        if (!v || typeof v !== "object" || Array.isArray(v) || !("id" in v))
          return reply(res, { error: 'Send { "id": "<workspace id>" } or { "id": null }' }, 400);
        try {
          return reply(res, await setCurrentClientWorkspace(root, (v as { id: unknown }).id));
        } catch (e) {
          // The message never echoes the request body (#1572).
          if (e instanceof ClientWorkspaceError) return reply(res, { error: e.message }, 400);
          return reply(res, { error: "Could not save the client workspace" }, 500);
        }
      },
      (e: unknown) => reply(res, { error: e instanceof BodyTooLargeError ? "Request body too large" : "Body must be a JSON object" }, bodyErrorStatus(e)),
    )
    .catch(() => undefined);
  return true;
};
