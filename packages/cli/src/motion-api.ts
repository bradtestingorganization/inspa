/**
 * Motion in source (core `edit/motion.ts`; the inspector's Motion section reads and writes it):
 *
 *   GET  /api/motion?sel=<file:line:col>[&definition=<file:line:col>][&all=1]
 *        →  { ok: true, enter, exit, hover, transition, states, source, system, writable, why? }
 *   POST /api/motion { sel, definition?, all?, patch: { enter?, exit?, hover?, transition?, states? }, title?, route?, direct? }
 *        →  { ok: true, files, diffs, message, motion, step? }
 *
 * `definition` with a call site as `sel` is one use of that component; `all` is every use. The write lands like a style
 * edit (style-edit-api.ts): one `inspector` session step, one Undo, headed by `title`. What can't be written for certain
 * is 422 `{ ok: false, reason, error }`, with `agent: true` on the refusals the agent can still do. Bad requests 400,
 * busy 409.
 *
 * Playing a motion or holding a state writes nothing: the editor posts `inspa:motion-replay` and `inspa:force-state` to
 * the overlay.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  checkpoint,
  editMotion,
  handEditedFiles,
  historyStep,
  isEditRunning,
  motionEditSummary,
  MotionError,
  parseMotionPatch,
  readMotion,
  type MotionPatch,
  type MotionTarget,
} from "@inspa/core";
import { parseRoute, type EditApiOptions } from "./edit-api.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";
import { failure } from "./scope-refusal.js";
import { parseDirect } from "./style-edit-api.js";

const MAX_BODY = 64 * 1024;

function refusal(res: ServerResponse, e: MotionError): void {
  const status = e.reason === "invalid" ? 400 : e.reason === "not-found" ? 404 : 422;
  sendJson(res, status, {
    ok: false,
    error: e.message,
    reason: e.reason,
    ...(e.reason === "no-rule" || e.reason === "ambiguous" || e.reason === "unsupported" ? { agent: true } : {}),
  });
}

function parseSel(v: unknown): string {
  if (typeof v !== "string" || !v.trim() || v.length > 2000) throw new MotionError("invalid", "`sel` is the element's source location (file:line:col).");
  return v.trim();
}

/** The element, and how far the change reaches. */
function parseTarget(sel: unknown, definition: unknown, all: boolean): MotionTarget {
  return { src: parseSel(sel), ...(definition ? { definition: parseSel(definition) } : {}), ...(all ? { all } : {}) };
}

export function createMotionApi(opts: EditApiOptions) {
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);

  async function read(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let target: MotionTarget;
    try {
      const q = new URL(req.url ?? "/", "http://x").searchParams;
      target = parseTarget(q.get("sel"), q.get("definition"), q.get("all") === "1");
    } catch (e) {
      return refusal(res, e as MotionError);
    }
    try {
      return sendJson(res, 200, { ok: true, ...(await readMotion(opts.root, target)) });
    } catch (e) {
      if (e instanceof MotionError) return refusal(res, e);
      throw e;
    }
  }

  async function write(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let target: MotionTarget;
    let patch: MotionPatch;
    let title: string | undefined;
    let route: string | undefined;
    let direct: string | undefined;
    try {
      const raw = (await readJsonBody(req, { maxBytes: MAX_BODY })) as Record<string, unknown>;
      target = parseTarget(raw.sel ?? raw.src, raw.definition, raw.all === true);
      patch = parseMotionPatch(raw.patch);
      route = parseRoute(raw.route);
      direct = parseDirect(raw.direct);
      title = parseDirect(raw.title);
    } catch (e) {
      if (e instanceof MotionError) return refusal(res, e);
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
        result = await editMotion(opts.root, { ...target, patch });
      } catch (e) {
        if (e instanceof MotionError) return refusal(res, e);
        throw e;
      }
      const message = motionEditSummary(result, patch);
      const prompt = direct ?? title ?? message;
      opts.history?.add(historyStep({ prompt, src: target.src, summary: message, files: result.files, diffs: result.diffs }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, {
            kind: "inspector",
            prompt,
            summary: message,
            src: target.src,
            ...(route ? { route } : {}),
            ...(direct ? { direct: true as const } : {}),
          });
          step = session.cur;
        } catch {
          /* the files are changed; it just isn't a step */
        }
      }
      return sendJson(res, 200, {
        ok: true,
        files: result.files,
        diffs: result.diffs,
        message,
        motion: result.after,
        ...(step !== undefined ? { step } : {}),
      });
    } finally {
      busy = false;
    }
  }

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path !== "/api/motion") return false;
    const run = req.method === "GET" ? read : req.method === "POST" ? write : null;
    if (!run) {
      res.writeHead(405, { allow: "GET, POST", "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Use GET or POST" }));
      return true;
    }
    run(req, res).catch((e: unknown) => {
      if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "failed" }));
    });
    return true;
  };
}
