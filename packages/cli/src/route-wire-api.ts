/**
 * Add a route to the app's router (SR-5, #1141), no agent:
 *
 *   POST /api/routes/add { route: "/pricing", file: "src/pages/Pricing.tsx", component: "Pricing" }
 *        →  { ok: true, changed, router, file?, message, step? }
 *
 * Core's `addRouteDeclaration` writes a `<Route>` + import (react-router JSX), a route object + import,
 * or an RR 7 `routes.ts` entry, and checks `discoverRoutes` reads the route back with its page. A
 * write is recorded as one `insert` session step, so Undo puts the router file back byte for byte. A
 * file router needs no write: `changed: false`, no step. Refusals answer 400 `invalid` /
 * `unnamed-param`, 409 `duplicate` or `busy`, 422 `no-router` / `unsupported` / `no-export` /
 * `name-taken`, each `{ ok: false, reason, error }`.
 *
 * Kept out of edit-api.ts: `edit-routes.ts` registers it with one line.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { addRouteDeclaration, checkpoint, handEditedFiles, historyStep, isEditRunning, RouteWireError } from "@inspa/core";
import type { EditApiOptions } from "./edit-api.js";
import { readBody } from "./http.js";

const MAX_BODY = 4 * 1024;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

const STATUS: Record<RouteWireError["reason"], number> = {
  invalid: 400,
  "unnamed-param": 400,
  duplicate: 409,
  "no-router": 422,
  unsupported: 422,
  "no-export": 422,
  "name-taken": 422,
  // Only the repoint (Make it a page, #1462) refuses these; adding a route never does.
  "not-found": 404,
  "has-page": 409,
};

interface AddRouteBody {
  route: string;
  file: string;
  component: string;
}

function parseBody(raw: unknown): AddRouteBody {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined;
  const str = (k: string) => (typeof o?.[k] === "string" ? (o[k] as string).trim() : "");
  const body = { route: str("route"), file: str("file"), component: str("component") };
  if (!body.route || !body.file || !body.component) throw new RouteWireError("Body must be JSON: { route, file, component }", "invalid");
  return body;
}

/** The request handler for one edit root; returns true when it handled the request. */
export function createRouteWireApi(opts: EditApiOptions) {
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);

  async function apply(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: AddRouteBody;
    try {
      let raw: unknown;
      try {
        raw = JSON.parse(await readBody(req, { maxBytes: MAX_BODY }));
      } catch {
        throw new RouteWireError("Body must be JSON: { route, file, component }", "invalid");
      }
      body = parseBody(raw);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: (e as Error).message, reason: "invalid" });
    }
    if (busy || isEditRunning(opts.root) || opts.session?.isBusy()) {
      return sendJson(res, 409, { ok: false, error: "Another edit is still running. Wait for it to finish, then add the route.", reason: "busy" });
    }
    busy = true;
    try {
      const session = await opts.session?.ensure().catch(() => undefined);
      if (session) {
        try {
          if ((await handEditedFiles(session)).length) await checkpoint(session, { kind: "manual", summary: "Edits made outside Inspa" });
        } catch {
          /* best effort */
        }
      }
      let result;
      try {
        result = addRouteDeclaration(opts.root, body.route, body.file, body.component);
      } catch (e) {
        if (!(e instanceof RouteWireError)) throw e;
        return sendJson(res, STATUS[e.reason], { ok: false, error: e.message, reason: e.reason });
      }
      if (!result.changed || !result.file) {
        return sendJson(res, 200, { ok: true, ...result, message: `${body.route} is already a route: the app takes it from ${body.file}` });
      }
      const prompt = `Route ${body.route}: draws ${body.component} (${body.file})`;
      const summary = `Added the route ${body.route} to ${result.file}`;
      opts.history?.add(historyStep({ prompt, files: [result.file], summary }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, { kind: "insert", prompt, summary, route: body.route });
          step = session.cur;
        } catch {
          /* the file is changed; it just isn't a step */
        }
      }
      return sendJson(res, 200, { ok: true, ...result, message: summary, ...(step !== undefined ? { step } : {}) });
    } finally {
      busy = false;
    }
  }

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path !== "/api/routes/add") return false;
    if (req.method === "POST") {
      apply(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: (e as Error).message, reason: "add-route-failed" });
      });
      return true;
    }
    res.writeHead(405, { allow: "POST", "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Use POST" }));
    return true;
  };
}
