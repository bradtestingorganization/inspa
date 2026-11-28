/**
 * Swap component (#405), no agent:
 *
 *   GET  /api/swap?target=<call site>&name=Card&file=src/components/Card.tsx
 *        →  { fromTag, toTag, kept, dropped, missing, children, childrenHidden, importAdded?, importRemoved?, file, src }
 *   POST /api/swap { target, component: { name, file }, route? }
 *        →  { ok: true, file, src, files, diffs, message, step?, …the plan }
 *
 * The GET is the preview the picker shows before applying (which props are dropped, which
 * imports change). The POST rewrites the call site with core's `swapJsxElement` and records it
 * as one `swap` session step (History, Undo restores the element and its imports, handoff).
 * Refusals answer 422 `{ ok: false, reason, error }` (`same`, `name-clash`, `definition`,
 * `not-found`, `invalid`); bad JSON is 400 and a busy root is 409 `busy`.
 *
 * Kept out of edit-api.ts: `server.ts` registers it with one line.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { checkpoint, handEditedFiles, historyStep, isEditRunning, planSwap, SwapEditError, swapJsxElement, swapStepPrompt } from "@inspa/core";
import { parseRoute, type EditApiOptions } from "./edit-api.js";
import { failure } from "./scope-refusal.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";

const MAX_BODY = 16 * 1024;

const refusal = (res: ServerResponse, e: unknown): boolean => {
  if (!(e instanceof SwapEditError)) return false;
  sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
  return true;
};

/** The request handler for one edit root; returns true when it handled the request. */
export function createSwapApi(opts: EditApiOptions) {
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);

  async function apply(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let target: string;
    let component: { name: string; file: string };
    let route: string | undefined;
    try {
      const raw = await readJsonBody(req, { maxBytes: MAX_BODY }) as Record<string, unknown>;
      if (!raw || typeof raw !== "object") throw new Error("Body must be a JSON object");
      if (typeof raw.target !== "string" || !raw.target.trim()) throw new Error("target is required");
      const c = raw.component as Record<string, unknown> | null;
      if (!c || typeof c !== "object" || typeof c.name !== "string" || typeof c.file !== "string" || !c.name || !c.file) throw new Error("component must be { name, file }");
      target = raw.target;
      component = { name: c.name, file: c.file };
      route = parseRoute(raw.route);
    } catch (e) {
      return sendJson(res, bodyErrorStatus(e), { ok: false, error: (e as Error).message, reason: "invalid-request" });
    }
    if (busy || isEditRunning(opts.root) || opts.session?.isBusy()) {
      return sendJson(res, 409, { ok: false, error: "Another edit is still running. Wait for it to finish.", reason: "busy" });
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
        result = await swapJsxElement(opts.root, { target, component });
      } catch (e) {
        if (refusal(res, e)) return;
        throw e;
      }
      const { diff, ...plan } = result;
      const prompt = swapStepPrompt(plan);
      const diffs = [diff];
      opts.history?.add(historyStep({ prompt, src: plan.src, component: plan.toTag, files: [plan.file], diffs }));
      let step: number | undefined;
      if (session) {
        try {
          const imports = [plan.importAdded ? `imported ${plan.toTag}` : "", plan.importRemoved ? `removed the ${plan.importRemoved} import` : ""].filter(Boolean).join(", ");
          await checkpoint(session, {
            kind: "swap",
            prompt,
            src: plan.src,
            component: plan.toTag,
            summary: `Swapped <${plan.fromTag}> for <${plan.toTag}> at ${target}${imports ? ` (${imports})` : ""}`,
            ...(route ? { route } : {}),
          });
          step = session.cur;
        } catch {
          /* the file is changed; it just isn't a step */
        }
      }
      return sendJson(res, 200, { ok: true, ...plan, files: [plan.file], diffs, message: prompt, ...(step !== undefined ? { step } : {}) });
    } finally {
      busy = false;
    }
  }

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path !== "/api/swap") return false;
    if (req.method === "GET") {
      const q = new URL(req.url ?? "/", "http://x").searchParams;
      const target = q.get("target") ?? "";
      const name = q.get("name") ?? "";
      const file = q.get("file") ?? "";
      if (!target || !name || !file) {
        sendJson(res, 400, { error: "target, name and file are required" });
        return true;
      }
      planSwap(opts.root, { target, component: { name, file } }).then(
        (plan) => sendJson(res, 200, plan),
        (e: unknown) => {
          if (!refusal(res, e)) sendJson(res, 500, { error: (e as Error).message });
        },
      );
      return true;
    }
    if (req.method === "POST") {
      apply(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "swap-failed" }));
      });
      return true;
    }
    res.writeHead(405, { allow: "GET, POST", "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Use GET or POST" }));
    return true;
  };
}
