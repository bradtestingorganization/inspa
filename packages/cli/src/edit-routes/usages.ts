/**
 * Component use counts: `GET /api/usages`.
 *
 *   GET /api/usages?component=Button  →  { component, uses }
 *
 * Counts JSX uses of a component under the root (#118), so the UI can say
 * "the <Button> component (affects N uses)".
 *
 * Split out of edit-api.ts (#957); registered in edit-routes.ts.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { countUsages } from "@inspa/core";
import type { EditApiOptions } from "../edit-api.js";
import { sendJson } from "./shared.js";

/** The request handler for component use counts: `GET /api/usages`; returns true when it handled the request. */
export function createUsagesApi(opts: EditApiOptions) {
  return function handle(req: IncomingMessage, res: ServerResponse, path: string): boolean {
    if (path === "/api/usages") {
      if (req.method !== "GET") {
        res.writeHead(405, { allow: "GET", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use GET" }));
        return true;
      }
      const component = new URL(req.url ?? "/", "http://x").searchParams.get("component") ?? "";
      try {
        sendJson(res, 200, { component, uses: countUsages(opts.root, component) });
      } catch (e) {
        sendJson(res, 400, { error: (e as Error).message });
      }
      return true;
    }
    return false;
  };
}
