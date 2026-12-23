/**
 * Direct write for CSS token projects (#1373), no agent:
 *
 *   POST /api/style-edit { src, changes: [{ prop, value, token?, from }], media?, themes?, direct?, route? }
 *        →  { ok: true, files, diffs, changes, message, step? }
 *
 * A plain typed request the UI recognised ("more padding", "use color-danger") arrives as one
 * property change with `from`, what the browser computed for the element. core's `editStyleRule`
 * writes it into the element's own stylesheet rule when that is certain (see its header),
 * recorded as one `inspector` session step (History, one Undo). `direct` is the text the designer
 * typed: it becomes the step's headline and marks the step `direct` ("Direct write" in History).
 * `media` and `themes` are the inspector's scope chip (IN-3, #703): the change goes into
 * `@media <media> { .class { … } }` or the project's dark rule instead (core parses both).
 *
 * Refusals answer 422 `{ ok: false, reason, error, agent: true }` (`no-class`, `no-rule`,
 * `ambiguous`, `shared`, `mismatch`, `not-found`, `no-dark`): the UI sends the typed request to the agent
 * instead. `unchanged` is 422 without `agent`. Bad requests 400, busy 409.
 *
 * Kept out of edit-api.ts: `edit-routes.ts` registers it with one line.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  checkpoint,
  editStyleRule,
  handEditedFiles,
  historyStep,
  isEditRunning,
  parseStyleRuleEdit,
  StyleRuleError,
  styleRuleEditSummary,
  type StyleRuleEditRequest,
} from "@inspa/core";
import { parseRoute, type EditApiOptions } from "./edit-api.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";
import { readTokens } from "./routes/tokens.js";
import { failure } from "./scope-refusal.js";

const MAX_BODY = 64 * 1024;
const MAX_DIRECT = 400;

/** The typed request (`direct`), trimmed and capped; undefined when the body has none. */
export function parseDirect(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const text = v.replace(/\s+/g, " ").trim();
  return text ? text.slice(0, MAX_DIRECT) : undefined;
}

export function createStyleEditApi(opts: EditApiOptions) {
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);

  async function apply(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let edit: StyleRuleEditRequest;
    let route: string | undefined;
    let direct: string | undefined;
    let title: string | undefined;
    try {
      const raw = (await readJsonBody(req, { maxBytes: MAX_BODY })) as Record<string, unknown>;
      edit = parseStyleRuleEdit(raw);
      route = parseRoute(raw.route);
      direct = parseDirect(raw.direct);
      title = parseDirect(raw.title);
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
        result = await editStyleRule(opts.root, edit, readTokens(opts.root).tokens);
      } catch (e) {
        if (e instanceof StyleRuleError) {
          const status = e.reason === "invalid" ? 400 : 422;
          return sendJson(res, status, {
            ok: false,
            error: e.message,
            reason: e.reason,
            ...(e.reason !== "unchanged" && e.reason !== "invalid" ? { agent: true } : {}),
          });
        }
        throw e;
      }
      const message = styleRuleEditSummary(result);
      const prompt = direct ?? title ?? message;
      const src = edit.src.trim();
      opts.history?.add(historyStep({ prompt, src, summary: message, files: result.files, diffs: result.diffs }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, {
            kind: "inspector",
            prompt,
            summary: message,
            src,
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
        changes: result.changes,
        message,
        ...(step !== undefined ? { step } : {}),
      });
    } finally {
      busy = false;
    }
  }

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path !== "/api/style-edit") return false;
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
