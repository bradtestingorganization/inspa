/**
 * What the edit routes (edit-api.ts and edit-routes/*.ts, split in #957) share: JSON answers,
 * body reading, and the per-server edit state.
 *
 * The state is one object per `EditApiOptions` (what `startServer` passes every factory in
 * edit-routes.ts), so all of these routes still behave as one API: one `busy` flag (only one
 * edit, undo or deterministic change at a time), one undo point for `POST /api/undo` without a
 * session, and one chain-editing history (#207) for the agent.
 */
import type { IncomingMessage } from "node:http";
import { EditHistory, MAX_EDIT_IMAGES, MAX_EDIT_IMAGE_BYTES, type Snapshot } from "@inspa/core";
import type { EditApiOptions } from "../edit-api.js";
import { EditTimings } from "./timing.js";

export const MAX_BODY = 1024 * 1024;
/** `POST /api/edit` may carry reference images (#269): room for all of them as base64, plus the rest. */
export const MAX_EDIT_BODY = MAX_BODY + Math.ceil((MAX_EDIT_IMAGES * MAX_EDIT_IMAGE_BYTES * 4) / 3) + 4096;

export class BadRequest extends Error {}

// The one JSON answer helper (#1104), re-exported for the edit routes.
export { sendJson } from "../http.js";

export function readBody(req: IncomingMessage, max = MAX_BODY): Promise<string> {
  return new Promise((ok, fail) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > max) {
        fail(new BadRequest("Request body is too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => ok(Buffer.concat(chunks).toString("utf8")));
    req.on("error", fail);
  });
}

export interface EditState {
  /** True while an edit is being set up (snapshot), an undo is running, or a deterministic edit writes. */
  busy: boolean;
  /** The last completed edit that changed files, ready for `POST /api/undo`. */
  lastEdit: Snapshot | undefined;
  /** Chain editing (#207): this server run's completed edits (shared with continued options, #208). */
  history: EditHistory;
  /** Timing (#1372): the last edit, waiting for its hot reload (see timing.ts). */
  timings: EditTimings;
}

const states = new WeakMap<EditApiOptions, EditState>();

/** The edit state for these options, made on first use. */
export function editState(opts: EditApiOptions): EditState {
  let st = states.get(opts);
  if (!st) {
    const made: EditState = { busy: false, lastEdit: undefined, history: opts.history ?? new EditHistory(), timings: new EditTimings() };
    // History actions (#205) wait while an edit is being set up, too.
    opts.session?.alsoBusyWhen(() => made.busy);
    states.set(opts, made);
    st = made;
  }
  return st;
}
