/**
 * Slots (competitor audit gap #2), no agent:
 *
 *   GET  /api/slots?src=<call site>
 *        →  { tag, src, component?: { name, file }, slots: [{ name, kind, render, declared, type?, required, written, items, editable, line? }] }
 *   POST /api/slot-edit { src, op, route? }
 *        →  { ok: true, file, src, files, diffs, message, missing, importAdded?, step? }
 *
 * `op` is one structured edit (core's `SlotRequestOp`): `fill` / `insert` / `replace` name a
 * Library component (`{ name, file }`, never raw JSX; the server writes `<Name …>` with its
 * required props defaulted), `text`, `clear` and `move` take an item index. Each edit rewrites the
 * call site with core's `editSlot` and is recorded as one `inspector` session step (History, Undo,
 * handoff). Refusals answer 422 `{ ok: false, reason, error }` (`code`, `not-text`, `required`,
 * `name-clash`, `unchanged`, `not-found`, `invalid`); bad JSON is 400 and a busy root is 409 `busy`.
 *
 * Kept out of edit-api.ts: registered with one line in edit-routes.ts.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { checkpoint, editSlot, handEditedFiles, historyStep, inspectSlots, isEditRunning, parseSlotOp, SlotEditError, type SlotRequestOp } from "@inspa/core";
import { parseRoute, type EditApiOptions } from "./edit-api.js";
import { failure } from "./scope-refusal.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";

const MAX_BODY = 16 * 1024;

/** The request handler for one edit root; returns true when it handled the request. */
export function createSlotApi(opts: EditApiOptions) {
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);

  async function apply(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let src: string;
    let op: SlotRequestOp;
    let route: string | undefined;
    try {
      const raw = (await readJsonBody(req, { maxBytes: MAX_BODY })) as Record<string, unknown>;
      if (!raw || typeof raw !== "object") throw new Error("Body must be a JSON object");
      if (typeof raw.src !== "string" || !raw.src.trim()) throw new Error("src is required");
      const parsed = parseSlotOp(raw.op);
      if (!parsed) throw new Error("op must be { op: fill|insert|replace|text|clear|move, slot, … }");
      src = raw.src;
      op = parsed;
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
        result = await editSlot(opts.root, { src, op });
      } catch (e) {
        if (e instanceof SlotEditError) return sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
        throw e;
      }
      const { diff, ...r } = result;
      const diffs = [diff];
      opts.history?.add(historyStep({ prompt: r.summary, src: r.src, component: r.tag, files: [r.file], diffs }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, {
            kind: "inspector",
            prompt: r.summary,
            src: r.src,
            component: r.tag,
            summary: `${r.summary} in ${r.file}${r.importAdded ? ` (${r.importAdded})` : ""}`,
            ...(route ? { route } : {}),
          });
          step = session.cur;
        } catch {
          /* the file is changed; it just isn't a step */
        }
      }
      return sendJson(res, 200, {
        ok: true,
        file: r.file,
        src: r.src,
        files: [r.file],
        diffs,
        message: r.summary,
        missing: r.missing,
        ...(r.importAdded ? { importAdded: r.importAdded } : {}),
        ...(step !== undefined ? { step } : {}),
      });
    } finally {
      busy = false;
    }
  }

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path === "/api/slots") {
      if (req.method !== "GET") {
        res.writeHead(405, { allow: "GET", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use GET" }));
        return true;
      }
      const src = new URL(req.url ?? "/", "http://x").searchParams.get("src") ?? "";
      if (!src) {
        sendJson(res, 400, { error: "src is required" });
        return true;
      }
      inspectSlots(opts.root, src).then(
        (info) => sendJson(res, 200, info),
        (e: unknown) =>
          e instanceof SlotEditError ? sendJson(res, 422, { error: e.message, reason: e.reason }) : sendJson(res, 400, { error: (e as Error).message }),
      );
      return true;
    }
    if (path === "/api/slot-edit") {
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use POST" }));
        return true;
      }
      apply(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "slot-edit-failed" }));
      });
      return true;
    }
    return false;
  };
}
