/**
 * Component use counts: `GET /api/usages`.
 *
 *   GET /api/usages?component=Button  →  { component, uses }
 *
 *   GET /api/usages?src=src/layout/PageHeader.tsx:14:9  →  { component, uses, file, pages }: the component whose code
 *     holds that line, the places that use it and the routes that show it; `component: null` when none does.
 *
 * Counts JSX uses of a component under the root (#118), so the UI can say
 * "the <Button> component (affects N uses)".
 *
 * Split out of edit-api.ts (#957); registered in edit-routes.ts.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { countUsages, partAt } from "@inspa/core";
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
      const query = new URL(req.url ?? "/", "http://x").searchParams;
      const at = /^(?:\.\/)?([^#]+?):(\d+)(?::\d+)?(?:#.*)?$/.exec(query.get("src") ?? "");
      if (at) {
        const part = partAt(opts.root, at[1]!, Number(at[2]));
        sendJson(res, 200, part ? { component: part.name, file: part.file, uses: part.places, pages: part.pages } : { component: null, uses: 0, pages: [] });
        return true;
      }
      const component = query.get("component") ?? "";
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
