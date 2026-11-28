/**
 * Mark as intentional (#1376), no agent:
 *
 *   POST /api/intentional/list { srcs: ["src/Header.tsx:8:7", …], values?: [{ src, kind, value }, …] }
 *        →  { intentional: { "src/Header.tsx:8:7": ["spacing"], … }, rules?: { file, levels, error? } }
 *   POST /api/intentional { target, kind, route? }
 *        →  { ok: true, file, src, tag, kind, how, files, diffs, message, step? }
 *
 * The list answers, for each element (`file:line:col`), which kinds of off-system value an inline
 * `inspa-ignore-*` comment marks as intentional there (`["*"]` = every kind); elements with
 * nothing marked are left out. It reads files only.
 * The team rules in `inspa.config.json` (#1496) count too: a kind they turn `"off"` is listed at
 * every element, a file they `ignore` answers `["*"]`, and each of `values` (what the page check
 * found: element, kind, value) that their `allow` list covers is listed as `"<kind>=<value>"`.
 * `rules` is there when a config file with a `check` key applies: its path, the level of every
 * kind, and `error` when it is broken (the defaults are then used).
 *
 * The POST writes `inspa-ignore-next-line <kind>` above the element with core's
 * `markIntentionalOnDisk` and records it as one session step, so Changes, Undo and the handoff
 * cover it like any other deterministic edit. `src` is the element's place after the edit (a new
 * comment line moves it down one). Refusals answer 422 `{ ok: false, reason, error }` (`unchanged`,
 * `cant-place`, `dependency`, `not-found`, `invalid`); bad JSON is 400 and a busy root is 409 `busy`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { checkRulesFor, summarizeCheckRules, MAX_INTENTIONAL_VALUES, type LiveValue, checkpoint, handEditedFiles, historyStep, IGNORE_KINDS, intentionalAt, isEditRunning, MarkIntentionalError, markIntentionalOnDisk, markIntentionalStepPrompt, MAX_INTENTIONAL_SRCS } from "@inspa/core";
import { parseRoute, type EditApiOptions } from "./edit-api.js";
import { failure } from "./scope-refusal.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";

const MAX_BODY = 512 * 1024;

const refusal = (res: ServerResponse, e: unknown): boolean => {
  if (!(e instanceof MarkIntentionalError)) return false;
  sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
  return true;
};

/** The request handler for one edit root; returns true when it handled the request. */
export function createIntentionalApi(opts: EditApiOptions) {
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);

  async function list(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let srcs: string[];
    let values: LiveValue[] = [];
    try {
      const raw = (await readJsonBody(req, { maxBytes: MAX_BODY })) as Record<string, unknown>;
      if (!raw || typeof raw !== "object" || !Array.isArray(raw.srcs)) throw new Error("srcs must be a list of file:line:col");
      srcs = raw.srcs.filter((s): s is string => typeof s === "string" && s.length < 1024).slice(0, MAX_INTENTIONAL_SRCS);
      if (Array.isArray(raw.values)) {
        const short = (s: unknown): s is string => typeof s === "string" && s.length < 1024;
        values = (raw.values as unknown[])
          .filter((v): v is LiveValue => !!v && typeof v === "object" && short((v as LiveValue).src) && short((v as LiveValue).kind) && short((v as LiveValue).value))
          .slice(0, MAX_INTENTIONAL_VALUES)
          .map((v) => ({ src: v.src, kind: v.kind, value: v.value }));
      }
    } catch (e) {
      return sendJson(res, bodyErrorStatus(e), { error: (e as Error).message });
    }
    const rules = summarizeCheckRules(checkRulesFor(opts.root));
    return sendJson(res, 200, { intentional: await intentionalAt(opts.root, srcs, values), ...(rules ? { rules } : {}) });
  }

  async function mark(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let target: string;
    let kind: string;
    let route: string | undefined;
    try {
      const raw = (await readJsonBody(req, { maxBytes: MAX_BODY })) as Record<string, unknown>;
      if (!raw || typeof raw !== "object") throw new Error("Body must be a JSON object");
      if (typeof raw.target !== "string" || !raw.target.trim()) throw new Error("target is required");
      if (typeof raw.kind !== "string" || !(IGNORE_KINDS as readonly string[]).includes(raw.kind)) throw new Error(`kind must be one of ${IGNORE_KINDS.join(", ")}`);
      target = raw.target;
      kind = raw.kind;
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
        result = await markIntentionalOnDisk(opts.root, { target, kind });
      } catch (e) {
        if (refusal(res, e)) return;
        throw e;
      }
      const { diff, ...r } = result;
      const prompt = markIntentionalStepPrompt(r);
      const diffs = [diff];
      opts.history?.add(historyStep({ prompt, src: r.src, files: r.files, diffs }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, { kind: "inspector", prompt, src: r.src, summary: `${prompt} at ${target}`, ...(route ? { route } : {}) });
          step = session.cur;
        } catch {
          /* the file is changed; it just isn't a step */
        }
      }
      return sendJson(res, 200, { ok: true, ...r, diffs, message: prompt, ...(step !== undefined ? { step } : {}) });
    } finally {
      busy = false;
    }
  }

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path !== "/api/intentional" && path !== "/api/intentional/list") return false;
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST", "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Use POST" }));
      return true;
    }
    const run = path === "/api/intentional" ? mark : list;
    run(req, res).catch((e: unknown) => {
      if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "intentional-failed" }));
    });
    return true;
  };
}
