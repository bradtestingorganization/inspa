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
import { BodyTooLargeError, takeStashedBody } from "../http.js";
import { EditTimings } from "./timing.js";

export const MAX_BODY = 1024 * 1024;
/** `POST /api/edit` may carry reference images (#269): room for all of them as base64, plus the rest. */
export const MAX_EDIT_BODY = MAX_BODY + Math.ceil((MAX_EDIT_IMAGES * MAX_EDIT_IMAGE_BYTES * 4) / 3) + 4096;

export class BadRequest extends Error {}

// The one JSON answer helper (#1104), re-exported for the edit routes.
export { sendJson } from "../http.js";

/**
 * The body as text, at most `max` bytes (else `BadRequest("Request body is too large")`). The router's command check
 * (command-check.ts) may have read it off the stream already: then it is the stashed copy (http.ts), taken here, or it
 * arrives through the edit routes' stand-in (source-rev.ts), which fails an over-cap stash with `BodyTooLargeError`.
 * Either way the route answers as it always has.
 */
export function readBody(req: IncomingMessage, max = MAX_BODY): Promise<string> {
  const stashed = takeStashedBody(req);
  if (stashed) {
    if (stashed.over || stashed.bytes.length > max) return Promise.reject(new BadRequest("Request body is too large"));
    return Promise.resolve(stashed.bytes.toString("utf8"));
  }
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
    req.on("error", (e) => fail(e instanceof BodyTooLargeError ? new BadRequest("Request body is too large") : e));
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
  /**
   * #198 Host leaves: stop every guest run (guest-runs.ts `hostLeaves`), resolving with their ids once their work is
   * on their refs. Set by the edit API; the daemon calls it when it closes.
   */
  guestsLeave?: () => Promise<string[]>;
  /**
   * #444 (RN-11 › Render): what the canvas's frames show (route, size, theme, scheme), newest first: the frame
   * snapshots' table. Set by the daemon; the check pass renders a run's route at each of these sizes too.
   */
  canvasFrames?: () => readonly CanvasFrameView[];
}

/** One canvas frame as the check pass reads it (the frame snapshots' `FrameShotSpec`). */
export interface CanvasFrameView {
  route: string;
  width: number;
  height: number;
  theme: string | null;
  scheme: "light" | "dark" | null;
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
