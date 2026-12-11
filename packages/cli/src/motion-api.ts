/**
 * Motion in source (MO-2, #1533; the inspector's Motion section, MO-1 #1507, reads and writes it):
 *
 *   GET  /api/motion?sel=<file:line:col>
 *        →  { ok: true, transition: [{ property, durationMs, easing, delayMs }],
 *             states: { hover?, active?, focusVisible?: [{ prop, value }] }, source, system, writable, why? }
 *   POST /api/motion { sel, patch: { transition?, states? }, route?, direct? }
 *        →  { ok: true, files, diffs, message, motion, step? }
 *
 * The write lands like a style edit (style-edit-api.ts): one `inspector` session step (History,
 * one Undo). core's `editMotion` picks the element's own styling system (CSS, CSS module,
 * Tailwind, inline style) and refuses what it can't write for certain: 422
 * `{ ok: false, reason, error }`, `library` when Framer Motion or GSAP drives the element
 * (read-only in v1), `agent: true` on the refusals the agent can still do. Bad requests 400, busy 409.
 *
 * Pinning a state for preview writes nothing: the editor posts `inspa:force-state` to the
 * overlay (`@inspa/protocol` overlay messages).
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

export function createMotionApi(opts: EditApiOptions) {
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);

  async function read(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let sel: string;
    try {
      sel = parseSel(new URL(req.url ?? "/", "http://x").searchParams.get("sel"));
    } catch (e) {
      return refusal(res, e as MotionError);
    }
    try {
      return sendJson(res, 200, { ok: true, ...(await readMotion(opts.root, sel)) });
    } catch (e) {
      if (e instanceof MotionError) return refusal(res, e);
      throw e;
    }
  }

  async function write(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let sel: string;
    let patch: MotionPatch;
    let route: string | undefined;
    let direct: string | undefined;
    try {
      const raw = (await readJsonBody(req, { maxBytes: MAX_BODY })) as Record<string, unknown>;
      sel = parseSel(raw.sel ?? raw.src);
      patch = parseMotionPatch(raw.patch);
      route = parseRoute(raw.route);
      direct = parseDirect(raw.direct);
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
        result = await editMotion(opts.root, { src: sel, patch });
      } catch (e) {
        if (e instanceof MotionError) return refusal(res, e);
        throw e;
      }
      const message = motionEditSummary(result, patch);
      const prompt = direct ?? message;
      opts.history?.add(historyStep({ prompt, src: sel, summary: message, files: result.files, diffs: result.diffs }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, {
            kind: "inspector",
            prompt,
            summary: message,
            src: sel,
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
