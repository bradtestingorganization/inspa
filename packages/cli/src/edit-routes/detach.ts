/**
 * Detach instance (#495), no agent:
 *
 *   POST /api/detach { src, route? }  →  { ok: true, file, src, tag, componentFile, dropped, importsAdded, importRemoved?, files, diffs, message, step }
 *
 * `src` is the instance's call site (`file:line:col`, the selection's `usage`). Core's
 * `detachInstance` inlines the repo component's returned JSX there with the props substituted,
 * adds the imports that JSX needs and drops the component's import when nothing else uses it.
 * Other usages are untouched. One `inspector` session step "Detach <StatusPill>"; `src` in the
 * answer is where the inlined JSX starts, to select. Refusals answer 422 `{ ok: false, reason,
 * error }` (`hooks`, `early-return`, `logic`, `spread`, `props`, `local`, `name-clash`,
 * `not-instance`, `not-repo`, `not-found`, `invalid`) and change nothing; busy is 409.
 *
 * Registered in edit-routes.ts. Busy flag, undo point and chain-editing history are shared with
 * the other edit routes (see shared.ts).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  checkpoint,
  handEditedFiles,
  detachInstance,
  DetachError,
  detachStepPrompt,
  historyStep,
  isEditRunning,
  recordEdit,
  snapshot,
} from "@inspa/core";
import type { EditApiOptions } from "../edit-api.js";
import { parseRoute } from "./request.js";
import { sendJson, readBody, BadRequest, editState } from "./shared.js";

/** The request handler for detach instance: `POST /api/detach`; returns true when it handled the request. */
export function createDetachApi(opts: EditApiOptions) {
  const st = editState(opts);
  const { history } = st;

  async function handleDetach(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let src: string;
    let route: string | undefined;
    try {
      const raw = JSON.parse(await readBody(req)) as Record<string, unknown>;
      if (!raw || typeof raw !== "object") throw new BadRequest("Body must be a JSON object");
      if (typeof raw.src !== "string" || !raw.src.trim()) throw new BadRequest("src must be the instance's file:line:col");
      src = raw.src.trim();
      route = parseRoute(raw.route);
    } catch (e) {
      const error = e instanceof BadRequest ? e.message : "Body must be JSON: { src }";
      return sendJson(res, 400, { ok: false, error, reason: "invalid-request" });
    }
    if (st.busy || isEditRunning(opts.root) || opts.session?.isBusy()) {
      return sendJson(res, 409, { ok: false, error: "Another edit is still running. Wait for it to finish.", reason: "busy" });
    }
    st.busy = true;
    try {
      const session = await opts.session?.ensure().catch(() => undefined);
      if (session) {
        try {
          if ((await handEditedFiles(session)).length) {
            await checkpoint(session, { kind: "manual", summary: "Edits made outside Inspa" });
          }
        } catch {
          /* best effort */
        }
      }
      const snap = session ? undefined : await snapshot(opts.root).catch(() => undefined);
      let result;
      try {
        result = await detachInstance(opts.root, { src });
      } catch (e) {
        if (e instanceof DetachError) return sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
        throw e;
      }
      const prompt = detachStepPrompt(result.tag);
      const diffs = [result.diff];
      history.add(historyStep({ prompt, src: result.src, component: result.tag, files: [result.file], diffs }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, {
            kind: "inspector",
            prompt,
            src: result.src,
            component: result.tag,
            summary: `${prompt} in ${result.file}`,
            ...(route ? { route } : {}),
          });
          step = session.cur;
        } catch {
          /* the file is changed; it just isn't a step */
        }
      } else if (snap) {
        st.lastEdit = await recordEdit(snap).catch(() => undefined);
      }
      return sendJson(res, 200, {
        ok: true,
        file: result.file,
        src: result.src,
        tag: result.tag,
        componentFile: result.componentFile,
        dropped: result.dropped,
        importsAdded: result.importsAdded,
        ...(result.importRemoved ? { importRemoved: result.importRemoved } : {}),
        files: [result.file],
        diffs,
        message: prompt,
        ...(step !== undefined ? { step } : {}),
      });
    } finally {
      st.busy = false;
    }
  }

  return function handle(req: IncomingMessage, res: ServerResponse, path: string): boolean {
    if (path !== "/api/detach") return false;
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST", "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Use POST" }));
      return true;
    }
    handleDetach(req, res).catch((e: unknown) => {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: (e as Error).message, reason: "detach-failed" });
    });
    return true;
  };
}
