/**
 * Replace image (#410), no agent:
 *
 *   GET  /api/replace-image?target=<file:line:col>  →  { kind, value, binding?, shared?, tag, alt? } (where the src comes from)
 *   GET  /api/replace-image/assets                  →  { folder, kind, assets: [{ path, name, bytes }], truncated }
 *   GET  /api/replace-image/file?path=src/assets/logo.svg  →  the image's bytes (the picker's thumbnails)
 *   POST /api/replace-image { target, asset? | upload?: { name, mediaType, data }, route? }
 *        →  { ok: true, file, src, asset, added, files, diffs, message, step? }
 *
 * The POST rewrites the element's `src` with core's `replaceImageOnDisk` (an upload is checked and
 * written to the assets folder first, like Asset drop) and records it as one session step, so one
 * History entry and one Undo cover the source edit and the new asset file.
 * Refusals answer 422 `{ ok: false, reason, error }` (`computed`, `no-src`, `not-found`, `same`,
 * `invalid`); bad JSON is 400 and a busy root is 409 `busy`.
 *
 * Kept out of edit-api.ts: `server.ts` registers it with one line.
 */
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  checkpoint,
  handEditedFiles,
  historyStep,
  IMAGE_FILE_RE,
  imageSourceAt,
  isEditRunning,
  listImageAssets,
  readResolved,
  resolveSource,
  ReplaceImageError,
  replaceImageOnDisk,
  replaceImageStepPrompt,
  resolveInsideRoot,
} from "@inspa/core";
import { parseRoute, type EditApiOptions } from "./edit-api.js";
import { failure } from "./scope-refusal.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";

/** A 2 MB asset is ~2.7 MB of base64. */
const MAX_BODY = 3 * 1024 * 1024;

const IMAGE_TYPES: Record<string, string> = {
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
};

const refusal = (res: ServerResponse, e: unknown): boolean => {
  if (!(e instanceof ReplaceImageError)) return false;
  sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
  return true;
};

/** The request handler for one edit root; returns true when it handled the request. */
export function createReplaceImageApi(opts: EditApiOptions) {
  let busy = false;
  opts.session?.alsoBusyWhen(() => busy);

  async function apply(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let target: string;
    let asset: string | undefined;
    let upload: unknown;
    let route: string | undefined;
    try {
      const raw = await readJsonBody(req, { maxBytes: MAX_BODY }) as Record<string, unknown>;
      if (!raw || typeof raw !== "object") throw new Error("Body must be a JSON object");
      if (typeof raw.target !== "string" || !raw.target.trim()) throw new Error("target is required");
      target = raw.target;
      if (raw.asset !== undefined) {
        if (typeof raw.asset !== "string" || !raw.asset) throw new Error("asset must be a repo path");
        asset = raw.asset;
      }
      if (raw.upload !== undefined) {
        if (!raw.upload || typeof raw.upload !== "object") throw new Error("upload must be { name, mediaType, data }");
        upload = raw.upload;
      }
      if (!asset === !upload) throw new Error("Send either asset or upload");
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
        // An upload gets Asset drop's checks (type, base64, 2 MB, SVG scripts) inside.
        result = await replaceImageOnDisk(opts.root, { target, ...(asset ? { asset } : {}), ...(upload ? { upload } : {}) });
      } catch (e) {
        if (refusal(res, e)) return;
        throw e;
      }
      const { diff, ...r } = result;
      const prompt = replaceImageStepPrompt(r.from, r.asset);
      const diffs = [diff];
      opts.history?.add(historyStep({ prompt, src: r.src, files: r.files, diffs }));
      let step: number | undefined;
      if (session) {
        try {
          const how = [r.added ? `added ${r.asset}` : "", r.importAdded ?? "", r.importUpdated ? `import ${r.importUpdated}` : "", r.importRemoved ? `removed ${r.importRemoved}` : ""]
            .filter(Boolean)
            .join("; ");
          await checkpoint(session, {
            kind: "inspector",
            prompt,
            src: r.src,
            summary: `Replaced the image at ${target} with ${r.asset}${how ? ` (${how})` : ""}`,
            ...(route ? { route } : {}),
          });
          step = session.cur;
        } catch {
          /* the files are changed; they just aren't a step */
        }
      }
      return sendJson(res, 200, { ok: true, ...r, diffs, message: prompt, ...(step !== undefined ? { step } : {}) });
    } finally {
      busy = false;
    }
  }

  async function serveFile(res: ServerResponse, rel: string): Promise<void> {
    const ext = /\.([a-z0-9]+)$/i.exec(rel)?.[1]?.toLowerCase() ?? "";
    let abs: string;
    try {
      abs = resolveInsideRoot(opts.root, rel);
    } catch {
      return sendJson(res, 400, { error: "That path is outside the project" });
    }
    if (!IMAGE_FILE_RE.test(rel) || !IMAGE_TYPES[ext]) return sendJson(res, 400, { error: "Only image files are served" });
    let bytes: Buffer;
    try {
      bytes = await readFile(abs);
    } catch {
      return sendJson(res, 404, { error: `${rel} doesn't exist` });
    }
    // An SVG shown as an <img> can't run script, and the CSP stops it when opened directly.
    res.writeHead(200, {
      "content-type": IMAGE_TYPES[ext]!,
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    });
    res.end(bytes);
  }

  return (req: IncomingMessage, res: ServerResponse, path: string): boolean => {
    if (path === "/api/replace-image/assets" || path === "/api/replace-image/file") {
      if (req.method !== "GET") {
        res.writeHead(405, { allow: "GET", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use GET" }));
        return true;
      }
      if (path === "/api/replace-image/assets") {
        try {
          sendJson(res, 200, listImageAssets(opts.root));
        } catch (e) {
          sendJson(res, 500, { error: (e as Error).message });
        }
        return true;
      }
      const rel = new URL(req.url ?? "/", "http://x").searchParams.get("path") ?? "";
      serveFile(res, rel).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, 500, { error: (e as Error).message });
      });
      return true;
    }
    if (path !== "/api/replace-image") return false;
    if (req.method === "GET") {
      const target = new URL(req.url ?? "/", "http://x").searchParams.get("target") ?? "";
      if (!target) {
        sendJson(res, 400, { error: "target is required" });
        return true;
      }
      (async () => {
        const loc = resolveSource(opts.root, target);
        let code: string;
        try {
          code = await readResolved(loc);
        } catch {
          throw new ReplaceImageError("not-found", `${loc.file} doesn't exist.`);
        }
        return imageSourceAt(code, loc.file, { line: loc.line, column: loc.column ?? 1 });
      })().then(
        (source) => sendJson(res, 200, source),
        (e: unknown) => {
          if (!refusal(res, e)) sendJson(res, 400, { error: (e as Error).message });
        },
      );
      return true;
    }
    if (req.method === "POST") {
      apply(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "replace-image-failed" }));
      });
      return true;
    }
    res.writeHead(405, { allow: "GET, POST", "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Use GET or POST" }));
    return true;
  };
}
