/**
 * Undo: `POST /api/undo`.
 *
 *   POST /api/undo  →  { ok: true, files, restored, removed }
 *
 * An alias of `POST /api/session/undo` (#205): with a design session, every edit is a
 * step and this goes back one step, as many times as there are steps (redo, jump and
 * drop are under `/api/session/…`, see session-state.ts). Without a session (e.g. it
 * couldn't start), it falls back to reverting the last edit once with core's
 * snapshot/restore (#54, #107). Either way only the files the steps changed move; the
 * user's other work is untouched. Answers 409 `{ ok: false, reason }` when there is
 * nothing to undo (`nothing-to-undo`), an edit or undo is running (`busy`), or a file
 * changed by hand since the step (`conflict`, with `files`).
 *
 * Split out of edit-api.ts (#957); registered in edit-routes.ts. Busy flag, undo point and
 * chain-editing history are shared with the other edit routes (see shared.ts).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  isEditRunning,
  restore,
  UndoConflictError,
} from "@inspa/core";
import type { EditApiOptions } from "../edit-api.js";
import { sendJson, editState } from "./shared.js";
import { failure } from "../scope-refusal.js";

/** The request handler for undo: `POST /api/undo`; returns true when it handled the request. */
export function createUndoApi(opts: EditApiOptions) {
  const st = editState(opts);
  const { history } = st;

  async function handleUndo(res: ServerResponse): Promise<void> {
    if (st.busy || isEditRunning(opts.root)) {
      return sendJson(res, 409, {
        ok: false,
        error: "An edit is still running. Wait for it to finish before undoing.",
        reason: "busy",
      });
    }
    // Every edit is a session step (#205): undo goes back one step, as often as there are steps.
    if (opts.session?.current()) {
      const r = await opts.session.act("undo");
      if (r.status === 200) st.lastEdit = undefined;
      if (r.status === 200 || r.body.reason !== "nothing-to-undo" || !st.lastEdit) return sendJson(res, r.status, r.body);
    }
    const edit = st.lastEdit;
    if (!edit) {
      return sendJson(res, 409, { ok: false, error: "There is no agent edit to undo.", reason: "nothing-to-undo" });
    }
    st.busy = true;
    try {
      const result = await restore(edit);
      st.lastEdit = undefined;
      history.pop(); // the undone step is no longer in the code
      return sendJson(res, 200, {
        ok: true,
        files: [...result.restored, ...result.removed].sort(),
        restored: result.restored,
        removed: result.removed,
      });
    } catch (e) {
      if (e instanceof UndoConflictError) {
        return sendJson(res, 409, { ok: false, error: e.message, reason: "conflict", files: e.files });
      }
      return sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "undo-failed" }));
    } finally {
      st.busy = false;
    }
  }


  return function handle(req: IncomingMessage, res: ServerResponse, path: string): boolean {
    if (path === "/api/undo") {
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use POST" }));
        return true;
      }
      handleUndo(res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message }));
      });
      return true;
    }
    return false;
  };
}
