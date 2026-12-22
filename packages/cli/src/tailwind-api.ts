/**
 * Tailwind class edits (#732), no agent:
 *
 *   GET  /api/tailwind  →  { tailwind: null } | { tailwind: { version, file, scaleFrom } }
 *   POST /api/tailwind-edit { items: [{ src, changes: [{ prop, value, token?, state? }] }], direct?, route? }
 *        →  { ok: true, files, diffs, items, message, offSystem, step? }
 *
 * When the project is styled with Tailwind (core `detectTailwind`), the Inspector's Apply sends
 * its pending changes here first. core's `editTailwindClasses` writes them into each element's
 * `className` as utilities (`p-4` → `p-6`, `bg-blue-600`, `p-[13px]` off the scale), all or
 * nothing, recorded as one `inspector` session step (History, one Undo). Refusals answer 422
 * `{ ok: false, reason, error, agent: true }` (`expression`: the className isn't a plain string,
 * `no-classname`, `unsupported`, `not-found`, `not-tailwind`): the UI then hands the change to the
 * agent with that note. `unchanged` is 422 without `agent`. Bad requests 400, busy 409.
 * `direct` (#1373) is a typed request the UI recognised ("more padding"): it becomes the step's
 * headline and marks the step `direct` ("Direct write" in History).
 *
 * Kept out of edit-api.ts: `edit-routes.ts` registers it with one line.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  checkpoint,
  detectTailwind,
  editTailwindClasses,
  handEditedFiles,
  historyStep,
  isEditRunning,
  parseTailwindItems,
  TailwindEditError,
  tailwindEditSummary,
  type TailwindEditItem,
} from "@inspa/core";
import { parseRoute, type EditApiOptions } from "./edit-api.js";
import { parseJsonText, readBody } from "./http.js";
import { parseDirect } from "./style-edit-api.js";

/** In bytes. The body is read with http.ts `readBody`, which also takes a body the router's command check already read (#12). */
const MAX_BODY = 128 * 1024;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

export function createTailwindApi(opts: EditApiOptions) {
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);

  async function apply(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let items: TailwindEditItem[];
    let route: string | undefined;
    let direct: string | undefined;
    let title: string | undefined;
    try {
      const raw = parseJsonText(await readBody(req, { maxBytes: MAX_BODY })) as Record<string, unknown>; // never a bare JSON.parse: its message quotes the body (#1572)
      items = parseTailwindItems(raw.items);
      route = parseRoute(raw.route);
      direct = parseDirect(raw.direct);
      title = parseDirect(raw.title);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: (e as Error).message, reason: "invalid" });
    }
    const tw = detectTailwind(opts.root);
    if (!tw) return sendJson(res, 422, { ok: false, reason: "not-tailwind", agent: true, error: "This project doesn't use Tailwind." });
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
        result = await editTailwindClasses(opts.root, items, tw.theme);
      } catch (e) {
        if (e instanceof TailwindEditError) {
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
      const message = tailwindEditSummary(result);
      // Direct write (#1373): a typed request the UI recognised; its text is the step's headline.
      const prompt = direct ?? title ?? message;
      opts.history?.add(historyStep({ prompt, ...(direct ? { summary: message } : {}), files: result.files, diffs: result.diffs }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, { kind: "inspector", prompt, summary: message, ...(route ? { route } : {}), ...(direct ? { direct: true as const } : {}) });
          step = session.cur;
        } catch {
          /* the files are changed; it just isn't a step */
        }
      }
      const offSystem = result.items.flatMap((i) => i.offSystem);
      return sendJson(res, 200, {
        ok: true,
        files: result.files,
        diffs: result.diffs,
        items: result.items,
        message,
        offSystem,
        ...(step !== undefined ? { step } : {}),
      });
    } finally {
      busy = false;
    }
  }

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path === "/api/tailwind") {
      if (req.method !== "GET" && req.method !== "HEAD") return false;
      const tw = detectTailwind(opts.root);
      sendJson(res, 200, { tailwind: tw ? { version: tw.version, file: tw.file, scaleFrom: tw.scaleFrom } : null });
      return true;
    }
    if (path !== "/api/tailwind-edit") return false;
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST", "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Use POST" }));
      return true;
    }
    apply(req, res).catch((e: unknown) => {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: (e as Error).message, reason: "failed" });
    });
    return true;
  };
}
