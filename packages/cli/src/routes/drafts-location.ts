import type { IncomingMessage } from "node:http";
import { DRAFT_LOCATION_LABELS, DRAFT_LOCATIONS, draftsLocation, isDraftLocation, setDraftsLocation } from "@inspa/core";
import { putDraftsLocationCommand } from "@inspa/protocol";
import { draftsSyncFor } from "../drafts-sync.js";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody } from "../http.js";
import { isRead, reply, type RouteFactory } from "./types.js";

export const DRAFTS_LOCATION_PATH = "/api/settings/drafts-location";

/** The route's refusal of a choice that isn't one: a plain sentence naming the choices, never the body sent back. */
export const DRAFTS_LOCATION_REFUSAL = `Pick where drafts live: ${DRAFT_LOCATIONS.join(", ")}.`;

/**
 * Saving where drafts live refuses in the route's own words, for the router's command check (command-check.ts
 * `ROUTE_REFUSALS`, #12): the schema refuses exactly the bodies this route does (no `drafts` among the choices), so a
 * refused body gets this route's 400 `{ error }`.
 */
export const DRAFTS_LOCATION_REFUSALS: ReadonlyMap<string, (body: unknown) => { status: 400; body: unknown } | undefined> = new Map([
  [putDraftsLocationCommand.name, () => ({ status: 400 as const, body: { error: DRAFTS_LOCATION_REFUSAL } })],
]);

/** What the Settings row (#312) shows: the choice on this machine, and every choice with its plain label. */
function body(root: string) {
  return {
    drafts: draftsLocation(root),
    choices: DRAFT_LOCATIONS.map((id) => ({ id, label: DRAFT_LOCATION_LABELS[id] })),
  };
}

async function put(req: IncomingMessage, root: string): Promise<[number, unknown]> {
  let input: unknown;
  try {
    input = await readJsonBody(req, { maxBytes: 10_000, empty: {} });
  } catch (e) {
    return [bodyErrorStatus(e), { error: e instanceof BodyTooLargeError ? "Request body too large" : "Body must be a JSON object" }];
  }
  const where = (input as { drafts?: unknown } | undefined)?.drafts;
  if (!isDraftLocation(where)) return [400, { error: DRAFTS_LOCATION_REFUSAL }];
  try {
    await setDraftsLocation(root, where);
  } catch (e) {
    return [500, { error: (e as Error).message }];
  }
  draftsSyncFor(root)?.refresh(); // start or stop the side-branch watch with the choice
  return [200, body(root)];
}

/**
 * `GET`/`PUT /api/settings/drafts-location` (#431): where drafts live (#393), for the editor's Settings row.
 * `PUT { drafts: "project" | "side-branch" | "local" }`. `local` is this machine's; the other two are the
 * team's (`inspa/settings.json`, committed).
 */
export const createDraftsLocationRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if (path !== DRAFTS_LOCATION_PATH) return false;
  const root = ctx.projectRoot;
  if (!root) return reply(res, { error: "no project root" }, 404);
  if (isRead(req)) {
    try {
      return reply(res, body(root));
    } catch (e) {
      return reply(res, { error: (e as Error).message }, 500);
    }
  }
  if (req.method === "PUT" || req.method === "POST") {
    void put(req, root).then(([status, out]) => reply(res, out, status));
    return true;
  }
  return reply(res, { error: "method not allowed" }, 405);
};
