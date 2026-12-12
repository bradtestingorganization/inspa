import type { IncomingMessage } from "node:http";
import { readAgentControls, readProjectHouseRules, writeHouseRules, HOUSE_RULES_FILE } from "@inspa/core";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody } from "../http.js";
import { isRead, reply, type RouteFactory } from "./types.js";

async function body(req: IncomingMessage): Promise<[number, unknown] | { value: unknown }> {
  try {
    return { value: await readJsonBody(req, { maxBytes: 100_000, empty: {} }) };
  } catch (e) {
    return [bodyErrorStatus(e), { error: e instanceof BodyTooLargeError ? "Request body too large" : "Body must be a JSON object" }];
  }
}

const rulesBody = (root: string) => {
  const r = readProjectHouseRules(root); // the dialog edits the repo's file, not a client workspace's rules (#1014)
  return { file: HOUSE_RULES_FILE, text: r?.text ?? "", truncated: r?.truncated ?? false, allow: r?.allow ?? [] };
};

/**
 * Designer controls (Ink v8, ui-revamp §12.7):
 *  - `GET`/`PUT /api/rules { text }`: the House rules in `.inspa/rules.md` (committed with the repo, read by every edit).
 *  - `GET /api/controls`: scope, locks, ask-first and the ask-first rules (`approval`, #142: which runs stop for
 *    approval) in `.inspa/controls.json`. An edit on a locked element is refused; the agent is told the scope and the
 *    locks. Its write, `PUT /api/controls` (and POST), is a command the router serves itself (command-routes.ts, #12).
 */
export const createControlsRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if (path !== "/api/rules" && path !== "/api/controls") return false;
  const root = ctx.projectRoot;
  if (!root) return reply(res, { error: "no project root" }, 404);
  const rules = path === "/api/rules";
  if (isRead(req)) {
    try {
      return reply(res, rules ? rulesBody(root) : readAgentControls(root));
    } catch (e) {
      return reply(res, { error: (e as Error).message }, 500);
    }
  }
  if (!rules || (req.method !== "PUT" && req.method !== "POST")) return reply(res, { error: "method not allowed" }, 405);
  void body(req).then((got) => {
    if (Array.isArray(got)) return reply(res, got[1], got[0]);
    try {
      writeHouseRules(root, (got.value as { text?: unknown }).text);
      return reply(res, rulesBody(root));
    } catch (e) {
      return reply(res, { error: (e as Error).message }, 400);
    }
  });
  return true;
};
