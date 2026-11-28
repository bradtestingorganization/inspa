/**
 * Reset element to session start (#470), no agent:
 *
 *   GET  /api/revert-element?target=src/App.tsx:12:7
 *        →  { changed, tag?, src?, files?, cssChanges?, reason?, error? }
 *   POST /api/revert-element { target, route? }
 *        →  { ok: true, tag, src, files, diffs, cssChanges, message, step? }
 *
 * The GET says whether the element differs from the session start (the UI disables the command
 * when it doesn't, with `error` as the tooltip): no session yet answers `{ changed: false,
 * reason: "no-session" }`, and a refusal answers `{ changed: false, reason, error }` (`new`,
 * `unmapped`, `not-found`, `invalid`). The POST restores the element's JSX and its own CSS rules
 * with core's `revertElementOnDisk` and records them as **one** `revert` session step, named
 * "Reset <Tag> to session start" in History, so Undo/Redo bring the edits back.
 * Refusals answer 422 `{ ok: false, reason, error }` (the reasons above plus `unchanged` and
 * `no-session`); bad JSON is 400 and a busy root is 409 `busy`.
 *
 * Kept out of edit-api.ts: `server.ts` registers it with one line.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { checkpoint, handEditedFiles, historyStep, isEditRunning, planRevertElement, RevertElementError, revertElementOnDisk, revertStepPrompt } from "@inspa/core";
import { parseRoute, type EditApiOptions } from "./edit-api.js";
import { failure } from "./scope-refusal.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";

const MAX_BODY = 16 * 1024;


const NO_SESSION = "Nothing has changed in this session yet.";

/** The request handler for one edit root; returns true when it handled the request. */
export function createRevertElementApi(opts: EditApiOptions) {
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);

  async function current() {
    await opts.session?.ready().catch(() => undefined);
    return opts.session?.current();
  }

  async function plan(res: ServerResponse, target: string): Promise<void> {
    const session = await current();
    if (!session) return sendJson(res, 200, { changed: false, reason: "no-session", error: NO_SESSION });
    try {
      const p = await planRevertElement(opts.root, session, target);
      sendJson(res, 200, { ...p, ...(p.changed ? {} : { reason: "unchanged", error: "This element hasn't changed in this session." }) });
    } catch (e) {
      if (e instanceof RevertElementError) return sendJson(res, 200, { changed: false, reason: e.reason, error: e.message });
      throw e;
    }
  }

  async function apply(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let target: string;
    let route: string | undefined;
    try {
      const raw = await readJsonBody(req, { maxBytes: MAX_BODY }) as Record<string, unknown>;
      if (!raw || typeof raw !== "object") throw new Error("Body must be a JSON object");
      if (typeof raw.target !== "string" || !raw.target.trim()) throw new Error("target is required");
      target = raw.target;
      route = parseRoute(raw.route);
    } catch (e) {
      return sendJson(res, bodyErrorStatus(e), { ok: false, error: (e as Error).message, reason: "invalid-request" });
    }
    if (busy || isEditRunning(opts.root) || opts.session?.isBusy()) {
      return sendJson(res, 409, { ok: false, error: "Another edit is still running. Wait for it to finish.", reason: "busy" });
    }
    busy = true;
    try {
      const session = await current();
      if (!session) return sendJson(res, 422, { ok: false, error: NO_SESSION, reason: "no-session" });
      try {
        if ((await handEditedFiles(session)).length) await checkpoint(session, { kind: "manual", summary: "Edits made outside Inspa" });
      } catch {
        /* best effort */
      }
      let result;
      try {
        const p = await planRevertElement(opts.root, session, target);
        if (!p.changed) return sendJson(res, 422, { ok: false, error: "This element hasn't changed in this session.", reason: "unchanged" });
        result = await revertElementOnDisk(opts.root, session, target);
      } catch (e) {
        if (e instanceof RevertElementError) return sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
        throw e;
      }
      const prompt = revertStepPrompt(result.tag);
      opts.history?.add(historyStep({ prompt, src: result.src, component: result.tag, files: result.files, diffs: result.diffs }));
      let step: number | undefined;
      try {
        const rules = result.cssChanges.map((c) => `${c.selector} ${c.change}`).join(", ");
        await checkpoint(session, {
          kind: "revert",
          prompt,
          src: result.src,
          component: result.tag,
          summary: `Reset <${result.tag}> at ${target} to the session start${rules ? ` (CSS: ${rules})` : ""}`,
          ...(route ? { route } : {}),
        });
        step = session.cur;
      } catch {
        /* the files are changed; they just aren't a step */
      }
      return sendJson(res, 200, { ok: true, ...result, message: prompt, ...(step !== undefined ? { step } : {}) });
    } finally {
      busy = false;
    }
  }

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path !== "/api/revert-element") return false;
    if (req.method === "GET") {
      const target = new URL(req.url ?? "/", "http://x").searchParams.get("target") ?? "";
      if (!target) {
        sendJson(res, 400, { error: "target is required" });
        return true;
      }
      plan(res, target).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, 500, { error: (e as Error).message });
      });
      return true;
    }
    if (req.method === "POST") {
      apply(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "revert-failed" }));
      });
      return true;
    }
    res.writeHead(405, { allow: "GET, POST", "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Use GET or POST" }));
    return true;
  };
}
