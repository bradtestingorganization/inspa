/**
 * Add label (#505), no agent:
 *
 *   GET  /api/set-attr?target=<file:line:col>&name=aria-label
 *        →  { tag, name, current?: { kind, value }, editable, reason?, suggestion?, file, src }
 *   POST /api/set-attr { target, name, value, expect?: string | null, route? }
 *        →  { ok: true, file, src, tag, name, value, old?, files, diffs, message, step? }
 *
 * The POST writes one string attribute (`alt`, `aria-label` or `title`) on the element's JSX with
 * core's `setAttrOnDisk` and records it as one session step, so History, Undo and the session
 * handoff cover it like any other deterministic edit. Refusals answer 422 `{ ok: false, reason, error }`
 * (`expression`, `dependency`, `stale`, `unchanged`, `not-found`, `invalid`); bad JSON is 400 and a
 * busy root is 409 `busy`.
 *
 * Kept out of edit-api.ts like the other deterministic edits: `server.ts` registers it with one line.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { checkpoint, handEditedFiles, historyStep, inspectAttr, isEditRunning, SetAttrError, setAttrOnDisk, setAttrStepPrompt } from "@inspa/core";
import { parseRoute, type EditApiOptions } from "./edit-api.js";
import { failure } from "./scope-refusal.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";

const MAX_BODY = 64 * 1024;
/** The attributes this endpoint writes: accessible names only. */
export const SETTABLE_ATTRS = new Set(["alt", "aria-label", "title"]);
const MAX_VALUE = 500;

const refusal = (res: ServerResponse, e: unknown): boolean => {
  if (!(e instanceof SetAttrError)) return false;
  sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
  return true;
};

const badName = (name: string) => `Only ${[...SETTABLE_ATTRS].join(", ")} can be set here, not ${name || "(none)"}.`;

/** The request handler for one edit root; returns true when it handled the request. */
export function createSetAttrApi(opts: EditApiOptions) {
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);

  async function apply(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let target: string;
    let name: string;
    let value: string;
    let expect: string | null | undefined;
    let route: string | undefined;
    try {
      const raw = await readJsonBody(req, { maxBytes: MAX_BODY }) as Record<string, unknown>;
      if (!raw || typeof raw !== "object") throw new Error("Body must be a JSON object");
      if (typeof raw.target !== "string" || !raw.target.trim()) throw new Error("target is required");
      if (typeof raw.name !== "string" || !SETTABLE_ATTRS.has(raw.name)) throw new Error(badName(String(raw.name ?? "")));
      if (typeof raw.value !== "string" || raw.value.length > MAX_VALUE) throw new Error(`value must be text of at most ${MAX_VALUE} characters`);
      if (raw.expect !== undefined && raw.expect !== null && typeof raw.expect !== "string") throw new Error("expect must be a string or null");
      target = raw.target;
      name = raw.name;
      value = raw.value;
      expect = raw.expect as string | null | undefined;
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
        result = await setAttrOnDisk(opts.root, { target, name, value, ...(expect !== undefined ? { expect } : {}) });
      } catch (e) {
        if (refusal(res, e)) return;
        throw e;
      }
      const { diff, ...r } = result;
      const prompt = setAttrStepPrompt(r);
      const diffs = [diff];
      opts.history?.add(historyStep({ prompt, src: r.src, files: r.files, diffs }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, {
            kind: "inspector",
            prompt,
            src: r.src,
            summary: `${prompt} at ${target}`,
            ...(route ? { route } : {}),
          });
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
    if (path !== "/api/set-attr") return false;
    if (req.method === "GET") {
      const q = new URL(req.url ?? "/", "http://x").searchParams;
      const target = q.get("target") ?? "";
      const name = q.get("name") ?? "";
      if (!target) {
        sendJson(res, 400, { error: "target is required" });
        return true;
      }
      if (!SETTABLE_ATTRS.has(name)) {
        sendJson(res, 400, { error: badName(name) });
        return true;
      }
      inspectAttr(opts.root, target, name).then(
        (info) => sendJson(res, 200, info),
        (e: unknown) => {
          if (!refusal(res, e)) sendJson(res, 400, { error: (e as Error).message });
        },
      );
      return true;
    }
    if (req.method === "POST") {
      apply(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "set-attr-failed" }));
      });
      return true;
    }
    res.writeHead(405, { allow: "GET, POST", "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Use GET or POST" }));
    return true;
  };
}
