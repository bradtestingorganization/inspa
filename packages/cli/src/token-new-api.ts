/**
 * New token from the Tokens tab (#494), no agent:
 *
 *   POST /api/tokens/new { name: "--color-brand-2", value: "#7c3aed", kind?: "color", route? }
 *        →  { ok: true, name, value, kind?, tokensFile, message, step? }
 *
 * The Tokens tab's **+ New token** → Keep: adds one custom property to the project's CSS tokens
 * file with Make token's writer (core `writeToken`, #409), placed after the last token of its
 * group in the file's own format, and records it as one `tokens` session step (one Undo).
 * Refusals answer 400 `invalid` or 422 `{ ok: false, reason: "exists" | "no-tokens-file", error }`;
 * a busy root is 409 `busy`.
 *
 * Kept out of edit-api.ts: `edit-routes.ts` registers it with one line.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { checkpoint, handEditedFiles, historyStep, isEditRunning, newTokenStepPrompt, parseNewToken, TokenWriteError, writeToken } from "@inspa/core";
import { parseRoute, type EditApiOptions } from "./edit-api.js";
import { readBody } from "./http.js";

/** In bytes. The body is read with http.ts `readBody`, which also takes a body the router's command check already read (#12). */
const MAX_BODY = 16 * 1024;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

const refusal = (res: ServerResponse, e: unknown): boolean => {
  if (!(e instanceof TokenWriteError)) return false;
  sendJson(res, e.reason === "invalid" ? 400 : 422, { ok: false, error: e.message, reason: e.reason });
  return true;
};

/** The request handler for one edit root; returns true when it handled the request. */
export function createNewTokenApi(opts: EditApiOptions) {
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);

  async function apply(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let token: ReturnType<typeof parseNewToken>;
    let route: string | undefined;
    try {
      let raw: unknown;
      try {
        // Not JSON, or over the limit: one answer that holds nothing from the body (#1572).
        raw = JSON.parse(await readBody(req, { maxBytes: MAX_BODY }));
      } catch {
        throw new TokenWriteError("Body must be JSON: { name, value }", "invalid");
      }
      token = parseNewToken(raw);
      route = parseRoute((raw as Record<string, unknown> | null)?.route);
    } catch (e) {
      if (refusal(res, e)) return;
      return sendJson(res, 400, { ok: false, error: (e as Error).message, reason: "invalid" });
    }
    if (busy || isEditRunning(opts.root) || opts.session?.isBusy()) {
      return sendJson(res, 409, { ok: false, error: "Another edit is still running. Wait for it to finish, then keep the token.", reason: "busy" });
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
        result = await writeToken(opts.root, token);
      } catch (e) {
        if (refusal(res, e)) return;
        throw e;
      }
      const prompt = newTokenStepPrompt(result);
      const summary = `Added ${result.name} to ${result.tokensFile}`;
      opts.history?.add(historyStep({ prompt, files: [result.tokensFile], summary }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, { kind: "tokens", prompt, summary, ...(route ? { route } : {}) });
          step = session.cur;
        } catch {
          /* the file is changed; it just isn't a step */
        }
      }
      return sendJson(res, 200, { ok: true, ...result, message: prompt, ...(step !== undefined ? { step } : {}) });
    } finally {
      busy = false;
    }
  }

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path !== "/api/tokens/new") return false;
    if (req.method === "POST") {
      apply(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: (e as Error).message, reason: "new-token-failed" });
      });
      return true;
    }
    res.writeHead(405, { allow: "POST", "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Use POST" }));
    return true;
  };
}
