/**
 * Find and replace text (#402), no agent:
 *
 *   GET  /api/replace-text?find=Invoice&matchCase=1&wholeWord=1  →  { matches: TextMatch[], truncated }
 *   POST /api/replace-text { find, replace, matchCase?, wholeWord?, ids?, route? }
 *        →  { ok: true, files, diffs, count, message, step? }
 *
 * The search lists every match in the app's visible copy (core's `findTextMatches`). The replace
 * rewrites the ticked matches (`ids`; all when omitted) with `replaceTextOnDisk` and records them
 * as **one** `text` session step, so one History entry and one Undo cover every file.
 * Refusals answer 422 `{ ok: false, reason, error }` (`invalid`, `no-matches`, `stale`); bad JSON is
 * 400 and a busy root is 409 `busy`.
 *
 * Kept out of edit-api.ts: `server.ts` registers it with one line.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  checkpoint,
  findTextMatches,
  handEditedFiles,
  diskProject,
  historyStep,
  isEditRunning,
  replaceStepPrompt,
  ReplaceTextError,
  replaceTextOnDisk,
  type ReplaceTextRequest,
} from "@inspa/core";
import { parseRoute, type EditApiOptions } from "./edit-api.js";
import { failure } from "./scope-refusal.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";

const MAX_BODY = 64 * 1024;
const MAX_FIND = 200;


const flag = (v: string | null) => v === "1" || v === "true";

/** The request handler for one edit root; returns true when it handled the request. */
export function createReplaceTextApi(opts: EditApiOptions) {
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);

  async function replace(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: ReplaceTextRequest;
    let route: string | undefined;
    try {
      const raw = await readJsonBody(req, { maxBytes: MAX_BODY }) as Record<string, unknown>;
      if (!raw || typeof raw !== "object") throw new Error("Body must be a JSON object");
      if (typeof raw.find !== "string" || !raw.find.trim() || raw.find.length > MAX_FIND) throw new Error(`find is required (at most ${MAX_FIND} characters)`);
      if (typeof raw.replace !== "string" || raw.replace.length > MAX_FIND) throw new Error(`replace is required (at most ${MAX_FIND} characters)`);
      if (raw.ids !== undefined && (!Array.isArray(raw.ids) || raw.ids.some((x) => typeof x !== "string"))) throw new Error("ids must be an array of match ids");
      route = parseRoute(raw.route);
      body = {
        find: raw.find,
        replace: raw.replace,
        matchCase: raw.matchCase === true,
        wholeWord: raw.wholeWord === true,
        ...(raw.ids ? { ids: raw.ids as string[] } : {}),
      };
    } catch (e) {
      return sendJson(res, bodyErrorStatus(e), { ok: false, error: (e as Error).message, reason: "invalid-request" });
    }
    if (body.ids && !body.ids.length) return sendJson(res, 422, { ok: false, error: "Tick at least one match.", reason: "invalid" });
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
        result = await replaceTextOnDisk(opts.root, body);
      } catch (e) {
        if (e instanceof ReplaceTextError) return sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
        throw e;
      }
      const prompt = replaceStepPrompt(body.find, body.replace, result.count, result.files.length);
      opts.history?.add(historyStep({ prompt, files: result.files, diffs: result.diffs }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, {
            kind: "text",
            prompt,
            summary: `Replaced "${body.find}" with "${body.replace}" in ${result.files.join(", ")}`,
            ...(route ? { route } : {}),
          });
          step = session.cur;
        } catch {
          /* the files are changed; they just aren't a step */
        }
      }
      return sendJson(res, 200, { ok: true, files: result.files, diffs: result.diffs, count: result.count, message: prompt, ...(step !== undefined ? { step } : {}) });
    } finally {
      busy = false;
    }
  }

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path !== "/api/replace-text") return false;
    if (req.method === "GET") {
      const q = new URL(req.url ?? "/", "http://x").searchParams;
      const find = q.get("find") ?? "";
      if (find.length > MAX_FIND) {
        sendJson(res, 400, { error: `find is at most ${MAX_FIND} characters` });
        return true;
      }
      try {
        sendJson(res, 200, findTextMatches(diskProject(opts.root), find, { matchCase: flag(q.get("matchCase")), wholeWord: flag(q.get("wholeWord")) }));
      } catch (e) {
        sendJson(res, 500, { error: (e as Error).message });
      }
      return true;
    }
    if (req.method === "POST") {
      replace(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "replace-failed" }));
      });
      return true;
    }
    res.writeHead(405, { allow: "GET, POST", "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Use GET or POST" }));
    return true;
  };
}
