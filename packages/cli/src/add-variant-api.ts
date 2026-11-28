/**
 * Add variant (#455), the context for one agent edit:
 *
 *   GET /api/add-variant?component=Button&prop=variant&value=ghost&base=secondary&description=…
 *       →  { ok: true, prompt, src, component, file, stylesheets, prop, values, value, base }
 *
 * A dry run: core's `addVariantContext` reads the component (its union-typed prop, the
 * stylesheets it imports) and the project's tokens, and `addVariantPrompt` writes the
 * structured prompt. Nothing is written here: the UI then runs that prompt through
 * `POST /api/edit` on `src` (the component's definition), so the change is one session
 * step (History, one Undo) like any other agent edit. Refusals answer 422
 * `{ ok: false, reason, error }` (`invalid`, `not-found`, `no-prop`, `exists`, `no-base`);
 * a missing parameter is 400.
 *
 * Kept out of edit-api.ts: `server.ts` registers it with one line.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { addVariantContext, AddVariantError, addVariantPrompt } from "@inspa/core";
import type { EditApiOptions } from "./edit-api.js";
import { sendJson } from "./http.js";
import { failure } from "./scope-refusal.js";

/** The request handler for one edit root; returns true when it handled the request. */
export function createAddVariantApi(opts: Pick<EditApiOptions, "root">) {
  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path !== "/api/add-variant") return false;
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET", "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Use GET" }));
      return true;
    }
    const q = new URL(req.url ?? "/", "http://x").searchParams;
    const component = q.get("component") ?? "";
    const prop = q.get("prop") ?? "";
    const value = q.get("value") ?? "";
    const base = q.get("base") || undefined;
    const description = q.get("description") ?? "";
    if (!component || !prop) {
      sendJson(res, 400, { ok: false, error: "component and prop are required", reason: "invalid-request" });
      return true;
    }
    try {
      const ctx = addVariantContext(opts.root, { component, prop, value, description, ...(base ? { base } : {}) });
      sendJson(res, 200, {
        ok: true,
        prompt: addVariantPrompt(ctx),
        src: ctx.src,
        component: ctx.component,
        file: ctx.file,
        stylesheets: ctx.stylesheets,
        prop: ctx.prop,
        values: ctx.values,
        value: ctx.value,
        base: ctx.base,
      });
    } catch (e) {
      if (e instanceof AddVariantError) sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
      else sendJson(res, ...failure(e, { ok: false, error: (e as Error).message }));
    }
    return true;
  };
}
