/**
 * Token edits: `GET /api/make-token` and `POST /api/tokens/value`.
 *
 * Make token (#409):
 *
 *   GET /api/make-token?name=--color-brand-2&value=%23ff3366&kind=color  →  { ok: true, tokensFile }
 *
 * A dry run for the Inspector's **Make token** form: the CSS tokens file a new token goes in
 * (without `name`, just that), or 422 `{ ok: false, reason: "exists" | "no-tokens-file", error }`
 * (400 `invalid` for a bad name or value). Nothing is written. The token itself is written by
 * `POST /api/edit` with `token: { name, value, kind? }`: the edit job adds it to the tokens file
 * after its "before" snapshot and the agent uses `var(--name)`, so both files are one session
 * step (one Undo). A refused token answers that edit 422 `token-refused` before any job starts.
 *
 * Edit a token's value (#423), no agent:
 *
 *   POST /api/tokens/value { name: "--color-primary", value: "#ff3366", route? }
 *        →  { ok: true, name, value, previous, tokensFile, message, step? }
 *
 * The Tokens tab's Edit → Keep: replaces exactly one declaration of the token in its CSS tokens
 * file (core `setTokenValue`), recorded as one `tokens` session step (one Undo). Refusals answer
 * 400 `invalid` or 422 `{ ok: false, reason: "not-found" | "not-css" | "no-mode", error }`; busy is 409.
 *
 * Per mode (competitor audit gap #5): `{ name, value, mode }` with `mode` `base`, a theme id
 * (`dark`, …) or `all` changes only that mode's declaration (`[data-theme="dark"]`, `.dark`,
 * `@media (prefers-color-scheme: dark)`, Tailwind `@variant dark`), adding one to that mode's
 * block when the token has none there; the answer adds `mode` and `files`. No `mode`: as before.
 *
 * Split out of edit-api.ts (#957); registered in edit-routes.ts. Busy flag, undo point and
 * chain-editing history are shared with the other edit routes (see shared.ts).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  checkpoint,
  handEditedFiles,
  parseTokenValueEdit,
  setTokenValue,
  TokenValueError,
  tokenValueStepDetail,
  tokenValueStepPrompt,
  checkNewToken,
  parseNewToken,
  TokenWriteError,
  isEditRunning,
  recordEdit,
  snapshot,
} from "@inspa/core";
import type { EditApiOptions } from "../edit-api.js";
import { parseRoute } from "./request.js";
import { sendJson, readBody, BadRequest, MAX_BODY, editState } from "./shared.js";
import { failure } from "../scope-refusal.js";

/** The request handler for token edits: `GET /api/make-token` and `POST /api/tokens/value`; returns true when it handled the request. */
export function createTokensEditApi(opts: EditApiOptions) {
  const st = editState(opts);

  /** Edit a token's value (#423): write the new value into its CSS tokens file, one `tokens` step. */
  async function handleTokenValue(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let edit: ReturnType<typeof parseTokenValueEdit>;
    let route: string | undefined;
    try {
      let raw: unknown;
      try {
        raw = JSON.parse(await readBody(req, MAX_BODY));
      } catch (e) {
        throw e instanceof BadRequest ? e : new BadRequest("Body must be JSON: { name, value }");
      }
      edit = parseTokenValueEdit(raw);
      route = parseRoute((raw as Record<string, unknown> | null)?.route);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: (e as Error).message, reason: "invalid" });
    }
    if (st.busy || isEditRunning(opts.root) || opts.session?.isBusy()) {
      return sendJson(res, 409, { ok: false, error: "An edit is still running. Wait for it to finish, then keep the token.", reason: "busy" });
    }
    st.busy = true;
    try {
      const session = await opts.session?.ensure().catch(() => undefined);
      if (session) {
        try {
          if ((await handEditedFiles(session)).length) {
            await checkpoint(session, { kind: "manual", summary: "Edits made outside Inspa" });
          }
        } catch {
          /* best effort */
        }
      }
      const snap = session ? undefined : await snapshot(opts.root).catch(() => undefined);
      let result;
      try {
        result = await setTokenValue(opts.root, edit);
      } catch (e) {
        if (e instanceof TokenValueError) return sendJson(res, e.reason === "invalid" ? 400 : 422, { ok: false, error: e.message, reason: e.reason });
        throw e;
      }
      const prompt = tokenValueStepPrompt(result);
      let step: number | undefined;
      if (session && result.previous !== result.value) {
        try {
          await checkpoint(session, {
            kind: "tokens",
            prompt,
            summary: `${prompt} in ${result.tokensFile}`,
            ...tokenValueStepDetail(result),
            ...(route ? { route } : {}),
          });
          step = session.cur;
        } catch {
          /* the file is changed; it just isn't a step */
        }
      } else if (snap) {
        st.lastEdit = await recordEdit(snap).catch(() => undefined);
      }
      return sendJson(res, 200, { ok: true, ...result, message: prompt, ...(step !== undefined ? { step } : {}) });
    } finally {
      st.busy = false;
    }
  }


  return function handle(req: IncomingMessage, res: ServerResponse, path: string): boolean {
    if (path === "/api/make-token") {
      // Make token (#409), a dry run: which tokens file a new token would go in, or why it can't.
      if (req.method !== "GET") {
        res.writeHead(405, { allow: "GET", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use GET" }));
        return true;
      }
      const q = new URL(req.url ?? "/", "http://x").searchParams;
      try {
        const name = q.get("name");
        const token = name ? parseNewToken({ name, value: q.get("value") ?? "", kind: q.get("kind") ?? undefined }) : undefined;
        sendJson(res, 200, { ok: true, ...checkNewToken(opts.root, token) });
      } catch (e) {
        if (e instanceof TokenWriteError) sendJson(res, e.reason === "invalid" ? 400 : 422, { ok: false, error: e.message, reason: e.reason });
        else sendJson(res, ...failure(e, { ok: false, error: (e as Error).message }));
      }
      return true;
    }
    if (path === "/api/tokens/value") {
      // Edit a token's value (#423): the Tokens tab's Keep.
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use POST" }));
        return true;
      }
      handleTokenValue(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message }));
      });
      return true;
    }
    return false;
  };
}
