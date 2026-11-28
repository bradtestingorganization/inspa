/**
 * Rename a token across the repo (#454), no agent:
 *
 *   GET  /api/tokens/rename?from=--blue-2&to=--color-accent
 *        →  { from, to, changes: [{ file, line, before, after }], files, truncated }
 *   POST /api/tokens/rename { from, to, route? }
 *        →  { ok: true, from, to, changes, files, count, message, step? }
 *
 * The GET is the preview the Tokens tab's Rename… shows (every file and line that changes). The
 * POST rewrites the definition and every reference with core's `renameToken` and records it as one
 * `tokens` session step (History, one Undo reverts every file). Refusals answer 400 `invalid` /
 * `same` or 422 `{ ok: false, reason, error }` (`not-found`, `taken`, `too-many`, `unsupported`);
 * bad JSON is 400 and a busy root is 409 `busy`.
 *
 * Kept out of edit-api.ts: `server.ts` registers it with one line.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { checkpoint, handEditedFiles, historyStep, isEditRunning, parseTokenRename, planTokenRename, renameToken, TokenRenameError, tokenRenameStepPrompt } from "@inspa/core";
import { parseRoute, type EditApiOptions } from "./edit-api.js";
import { failure } from "./scope-refusal.js";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody, sendJson } from "./http.js";

const MAX_BODY = 16 * 1024;

const refusal = (res: ServerResponse, e: unknown): boolean => {
  if (!(e instanceof TokenRenameError)) return false;
  sendJson(res, e.reason === "invalid" || e.reason === "same" ? 400 : 422, { ok: false, error: e.message, reason: e.reason });
  return true;
};

/** The request handler for one edit root; returns true when it handled the request. */
export function createTokenRenameApi(opts: EditApiOptions) {
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);

  async function apply(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let rename: ReturnType<typeof parseTokenRename>;
    let route: string | undefined;
    try {
      let raw: unknown;
      try {
        raw = await readJsonBody(req, { maxBytes: MAX_BODY });
      } catch (e) {
        if (e instanceof BodyTooLargeError) throw e;
        throw new TokenRenameError("Body must be JSON: { from, to }", "invalid");
      }
      rename = parseTokenRename(raw);
      route = parseRoute((raw as Record<string, unknown>).route);
    } catch (e) {
      if (refusal(res, e)) return;
      return sendJson(res, bodyErrorStatus(e), { ok: false, error: (e as Error).message, reason: "invalid" });
    }
    if (busy || isEditRunning(opts.root) || opts.session?.isBusy()) {
      return sendJson(res, 409, { ok: false, error: "Another edit is still running. Wait for it to finish, then rename the token.", reason: "busy" });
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
        result = await renameToken(opts.root, rename);
      } catch (e) {
        if (refusal(res, e)) return;
        throw e;
      }
      const prompt = tokenRenameStepPrompt(result);
      const summary = `Renamed ${result.from} to ${result.to}: ${result.count} ${result.count === 1 ? "line" : "lines"} in ${result.files.join(", ")}`;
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
    if (path !== "/api/tokens/rename") return false;
    if (req.method === "GET") {
      const q = new URL(req.url ?? "/", "http://x").searchParams;
      try {
        const plan = planTokenRename(opts.root, parseTokenRename({ from: q.get("from") ?? "", to: q.get("to") ?? "" }));
        sendJson(res, 200, plan);
      } catch (e) {
        if (!refusal(res, e)) sendJson(res, 500, { error: (e as Error).message });
      }
      return true;
    }
    if (req.method === "POST") {
      apply(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "rename-failed" }));
      });
      return true;
    }
    res.writeHead(405, { allow: "GET, POST", "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Use GET or POST" }));
    return true;
  };
}
