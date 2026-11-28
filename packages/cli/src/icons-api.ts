/**
 * Icon picker (#473), no agent:
 *
 *   GET  /api/icons                               →  { sources: [{ kind, label, count, partial? }], icons: [{ name, from, source, default?, preview? }] }
 *   GET  /api/icons/at?target=<file:line:col>     →  { name, from, line, column, wrapped, src } (the icon the selection is or directly wraps)
 *   GET  /api/icons/preview?name=HelpIcon&from=src/components/icons/HelpIcon.tsx  →  the icon as static SVG (local icons and SVGR files)
 *   POST /api/icons/swap { target, icon: { name, from }, route? }
 *        →  { ok: true, file, src, files, diffs, message, step?, from, to }
 *
 * The POST swaps the icon with core's `swapIconOnDisk` (the tag changes, every prop stays, the
 * import follows) and records it as one session step, so History and Undo cover it.
 * Refusals answer 422 `{ ok: false, reason, error }` (`not-icon`, `not-found`, `same`,
 * `name-clash`, `unknown-icon`, `invalid`); bad JSON is 400 and a busy root is 409 `busy`.
 *
 * Kept out of edit-api.ts: `server.ts` registers it with one line.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { checkpoint, detectIcons, handEditedFiles, historyStep, iconAtOnDisk, iconPreviewSvg, IconSwapError, iconSwapStepPrompt, isEditRunning, swapIconOnDisk } from "@inspa/core";
import { parseRoute, type EditApiOptions } from "./edit-api.js";
import { parseJsonText, sendJson } from "./http.js";

const MAX_BODY = 64 * 1024;

async function readBody(req: IncomingMessage): Promise<string> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY) throw new Error("Request body is too large");
  }
  return raw;
}

const refusal = (res: ServerResponse, e: unknown): boolean => {
  if (!(e instanceof IconSwapError)) return false;
  sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
  return true;
};

/** The request handler for one edit root; returns true when it handled the request. */
export function createIconsApi(opts: EditApiOptions) {
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);

  async function swap(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let target: string;
    let icon: { name: string; from: string };
    let route: string | undefined;
    try {
      const raw = parseJsonText(await readBody(req)) as Record<string, unknown>; // never a bare JSON.parse: its message quotes the body (#1572)
      if (!raw || typeof raw !== "object") throw new Error("Body must be a JSON object");
      if (typeof raw.target !== "string" || !raw.target.trim()) throw new Error("target is required");
      target = raw.target;
      const i = raw.icon as Record<string, unknown> | undefined;
      if (!i || typeof i !== "object" || typeof i.name !== "string" || typeof i.from !== "string" || !i.name || !i.from) throw new Error("icon must be { name, from }");
      icon = { name: i.name, from: i.from };
      route = parseRoute(raw.route);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: (e as Error).message, reason: "invalid-request" });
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
        result = await swapIconOnDisk(opts.root, { target, icon });
      } catch (e) {
        if (refusal(res, e)) return;
        throw e;
      }
      const { diff, ...r } = result;
      const prompt = iconSwapStepPrompt(r.from.name, r.to.name);
      const diffs = [diff];
      opts.history?.add(historyStep({ prompt, src: r.src, files: r.files, diffs }));
      let step: number | undefined;
      if (session) {
        try {
          const how = [r.importAdded ?? "", r.importRemoved ? `removed the ${r.importRemoved} import` : ""].filter(Boolean).join("; ");
          await checkpoint(session, {
            kind: "inspector",
            prompt,
            src: r.src,
            summary: `Swapped the icon at ${target} from ${r.from.name} to ${r.to.name}${how ? ` (${how})` : ""}`,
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
    if (path !== "/api/icons" && !path.startsWith("/api/icons/")) return false;
    const params = new URL(req.url ?? "/", "http://x").searchParams;
    if (path === "/api/icons/swap") {
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use POST" }));
        return true;
      }
      swap(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: (e as Error).message, reason: "icon-swap-failed" });
      });
      return true;
    }
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET", "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Use GET" }));
      return true;
    }
    if (path === "/api/icons") {
      try {
        sendJson(res, 200, detectIcons(opts.root));
      } catch (e) {
        sendJson(res, 500, { error: (e as Error).message });
      }
      return true;
    }
    if (path === "/api/icons/at") {
      const target = params.get("target") ?? "";
      if (!target) {
        sendJson(res, 400, { error: "target is required" });
        return true;
      }
      iconAtOnDisk(opts.root, target).then(
        (at) => sendJson(res, 200, at),
        (e: unknown) => {
          if (!refusal(res, e)) sendJson(res, 400, { error: (e as Error).message });
        },
      );
      return true;
    }
    if (path === "/api/icons/preview") {
      let svg: string | null;
      try {
        svg = iconPreviewSvg(opts.root, { name: params.get("name") ?? "", from: params.get("from") ?? "" });
      } catch {
        svg = null;
      }
      if (svg === null) {
        sendJson(res, 404, { error: "No preview for that icon" });
        return true;
      }
      // Shown as an <img>, an SVG can't run script; the CSP stops it when opened directly.
      res.writeHead(200, {
        "content-type": "image/svg+xml",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      });
      res.end(svg);
      return true;
    }
    sendJson(res, 404, { error: "Unknown icons endpoint" });
    return true;
  };
}
