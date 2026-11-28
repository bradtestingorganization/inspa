/**
 * Selection colours (#515), no agent:
 *
 *   POST /api/selection-colours { from, to, rules: [{ file, selector }], route? }
 *        →  { ok: true, files, diffs, count, rewritten, message, step? }
 *
 * `from` is a token (`--color-ink-muted`) or a raw colour, `to` a token; `rules` are the style
 * rules the canvas overlay found colouring the selection (the designer chose whether rules
 * shared with elements outside it are included). core's `swapSelectionColour` rewrites them and
 * the write is recorded as one `inspector` session step (History, one Undo).
 * Refusals answer 422 `{ ok: false, reason, error }` (`not-found`), bad requests 400
 * (`invalid`), a busy root 409 `busy`.
 *
 * Kept out of edit-api.ts: `server.ts` registers it with one line.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  checkpoint,
  handEditedFiles,
  historyStep,
  isEditRunning,
  parseSelectionColourSwap,
  SelectionColourError,
  selectionColourPrompt,
  swapSelectionColour,
  type SelectionColourSwap,
} from "@inspa/core";
import { parseRoute, type EditApiOptions } from "./edit-api.js";
import { failure } from "./scope-refusal.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";

const MAX_BODY = 128 * 1024;


/** The request handler for one edit root; returns true when it handled the request. */
export function createSelectionColoursApi(opts: EditApiOptions) {
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);

  async function apply(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let swap: SelectionColourSwap;
    let route: string | undefined;
    try {
      const raw = await readJsonBody(req, { maxBytes: MAX_BODY }) as Record<string, unknown>;
      swap = parseSelectionColourSwap(raw);
      route = parseRoute(raw.route);
    } catch (e) {
      return sendJson(res, bodyErrorStatus(e), { ok: false, error: (e as Error).message, reason: "invalid" });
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
        result = await swapSelectionColour(opts.root, swap);
      } catch (e) {
        if (e instanceof SelectionColourError) return sendJson(res, e.reason === "invalid" ? 400 : 422, { ok: false, error: e.message, reason: e.reason });
        throw e;
      }
      const prompt = selectionColourPrompt(swap, result);
      opts.history?.add(historyStep({ prompt, files: result.files, diffs: result.diffs }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, { kind: "inspector", prompt, summary: prompt, ...(route ? { route } : {}) });
          step = session.cur;
        } catch {
          /* the files are changed; it just isn't a step */
        }
      }
      return sendJson(res, 200, { ok: true, files: result.files, diffs: result.diffs, count: result.count, rewritten: result.rewritten, message: prompt, ...(step !== undefined ? { step } : {}) });
    } finally {
      busy = false;
    }
  }

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path !== "/api/selection-colours") return false;
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST", "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Use POST" }));
      return true;
    }
    apply(req, res).catch((e: unknown) => {
      if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "failed" }));
    });
    return true;
  };
}
