/**
 * The design system's health and its one-click fixes (the Design system UX docs page), no agent:
 *
 *   GET  /api/system/audit           →  { uses: { "--x": { n, files } }, raw: [{ kind, value, prop, file, line }], rawTruncated, imports, files }
 *   POST /api/system/fix { …fix, dryRun: true }  →  { kind, changes: [{ file, line, before, after }], files, stale, summary }
 *   POST /api/system/fix { …fix, route? }        →  the same, written, + { ok: true, message, step? }
 *
 * The audit is core's `auditSystem` over the tokens `GET /api/tokens` lists (one read of the project instead of one
 * Where used scan per token). A fix is `snap`, `merge`, `remove` or `make-token` (core `parseSystemFix`); the dry run
 * is the preview the System tab shows, and the write is one `tokens` session step (History, one Undo). Refusals
 * answer 400 `invalid` or 422 `{ ok: false, reason, error }`; a busy root is 409 `busy`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { applySystemFix, auditSystem, checkpoint, handEditedFiles, historyStep, isEditRunning, parseSystemFix, planSystemFix, SystemFixError } from "@inspa/core";
import { parseRoute, type EditApiOptions } from "./edit-api.js";
import { failure } from "./scope-refusal.js";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody, sendJson } from "./http.js";
import { readTokens } from "./routes/tokens.js";

const MAX_BODY = 256 * 1024;

const refusal = (res: ServerResponse, e: unknown): boolean => {
  if (!(e instanceof SystemFixError)) return false;
  sendJson(res, e.reason === "invalid" ? 400 : 422, { ok: false, error: e.message, reason: e.reason });
  return true;
};

export function createSystemApi(opts: EditApiOptions) {
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);

  async function fix(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let raw: Record<string, unknown>;
    let parsed: ReturnType<typeof parseSystemFix>;
    try {
      try {
        raw = ((await readJsonBody(req, { maxBytes: MAX_BODY })) ?? {}) as Record<string, unknown>;
      } catch (e) {
        if (e instanceof BodyTooLargeError) throw e;
        throw new SystemFixError("Body must be JSON: { kind, … }", "invalid");
      }
      parsed = parseSystemFix(raw);
    } catch (e) {
      if (refusal(res, e)) return;
      return sendJson(res, bodyErrorStatus(e), { ok: false, error: (e as Error).message, reason: "invalid" });
    }
    if (raw.dryRun === true) {
      try {
        return sendJson(res, 200, planSystemFix(opts.root, parsed));
      } catch (e) {
        if (refusal(res, e)) return;
        throw e;
      }
    }
    const route = parseRoute(raw.route);
    if (busy || isEditRunning(opts.root) || opts.session?.isBusy()) {
      return sendJson(res, 409, { ok: false, error: "Another edit is still running. Wait for it to finish, then apply the fix.", reason: "busy" });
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
        result = await applySystemFix(opts.root, parsed);
      } catch (e) {
        if (refusal(res, e)) return;
        throw e;
      }
      const prompt = result.summary;
      const summary = `${result.summary} (${result.files.join(", ")})`;
      opts.history?.add(historyStep({ prompt, files: result.files, summary }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, { kind: "tokens", prompt, summary, ...(route ? { route } : {}) });
          step = session.cur;
        } catch {
          /* the files are changed; it just isn't a step */
        }
      }
      return sendJson(res, 200, { ok: true, ...result, message: prompt, ...(step !== undefined ? { step } : {}) });
    } finally {
      busy = false;
    }
  }

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path === "/api/system/audit") {
      if (req.method !== "GET") {
        res.writeHead(405, { allow: "GET", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use GET" }));
        return true;
      }
      try {
        const names = readTokens(opts.root).tokens.map((t) => t.name);
        sendJson(res, 200, auditSystem(opts.root, names));
      } catch (e) {
        sendJson(res, 500, { error: (e as Error).message });
      }
      return true;
    }
    if (path !== "/api/system/fix") return false;
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST", "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Use POST" }));
      return true;
    }
    fix(req, res).catch((e: unknown) => {
      if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "fix-failed" }));
    });
    return true;
  };
}
