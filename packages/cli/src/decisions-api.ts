/**
 * Decision memory's route (#657, master doc › E15 › PN-10 Decisions): `GET /api/decisions?q=&screen=&component=`
 * answers `{ decisions }`, every pick with its losers, criteria, votes and reasons, newest first (core
 * `listDecisions` then `searchDecisions`). Read only: building the index writes nothing. The Decisions panel (⌘6)
 * and the hand-off read it. Described as `canvas.decisions` in `@inspa/protocol`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { listDecisions, searchDecisions } from "@inspa/core";
import type { EditApiOptions } from "./edit-api.js";
import { sendJson } from "./edit-routes/shared.js";

export const DECISIONS_PATH = "/api/decisions";
/** Longest query value read; longer ones are cut. */
const MAX_QUERY = 500;

export function createDecisionsApi(opts: EditApiOptions) {
  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { ok: false, error: "Use GET", reason: "invalid-request" });
    const url = new URL(req.url ?? DECISIONS_PATH, "http://127.0.0.1");
    const param = (k: string) => {
      const v = url.searchParams.get(k)?.trim().slice(0, MAX_QUERY);
      return v ? v : undefined;
    };
    const q = param("q");
    const screen = param("screen");
    const component = param("component");
    const index = await listDecisions(opts.root);
    const decisions = searchDecisions(index, { ...(q ? { q } : {}), ...(screen ? { screen } : {}), ...(component ? { component } : {}) });
    return sendJson(res, 200, { decisions });
  }

  return function route(req: IncomingMessage, res: ServerResponse, path: string): boolean {
    if (path !== DECISIONS_PATH) return false;
    handle(req, res).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: "Couldn't read the decisions. Try again.", reason: "decisions-failed" });
    });
    return true;
  };
}
