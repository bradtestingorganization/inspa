/**
 * Assets and fonts: `GET`/`POST /api/assets` and `GET`/`POST /api/fonts`.
 *
 *   GET  /api/assets  → { folder, source: "config" | "detected" | "default", kind: "bundled" | "public" }
 *   POST /api/assets  { name, mediaType, data } → { ok, path, folder } (#296, "Add to <folder>"):
 *   writes the file only, as its own session step.
 *
 * Font library (#341), no agent:
 *
 *   GET  /api/fonts?q=play  →  { fonts: [{ family, category }] }   (a bundled list of popular Google Fonts)
 *   POST /api/fonts { source: "google", family, category? }
 *        | { source: "local", family, category?, mediaType: "font/woff2" | "font/woff" | "font/ttf" | "font/otf", data: <base64> }
 *        →  { ok: true, family, token, value, tokensFile, files, step? }
 *
 * Adds the font to the project's CSS tokens file (`@import` of Google Fonts, or the file in `fonts/`
 * next to it plus an `@font-face`) and a new `--font-<name>` token, recorded as a `tokens` session
 * step: a design-system change, labelled so in History and the handoff. Refusals answer 400
 * (bad request) or 422 (`--font-x` exists, no CSS tokens file); busy is 409.
 *
 * Split out of edit-api.ts (#957); registered in edit-routes.ts. Busy flag, undo point and
 * chain-editing history are shared with the other edit routes (see shared.ts).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  checkpoint,
  handEditedFiles,
  AssetError,
  detectAssetsFolder,
  parseAssetUpload,
  prepareAsset,
  writeAsset,
  type PreparedAsset,
  addFont,
  FontError,
  fontStepPrompt,
  parseAddFont,
  searchFonts,
  isEditRunning,
  recordEdit,
  snapshot,
} from "@inspa/core";
import type { EditApiOptions } from "../edit-api.js";
import { ADD_FONT_BODY_MAX } from "./font-body.js";
import { parseRoute } from "./request.js";
import { sendJson, readBody, BadRequest, MAX_EDIT_BODY, editState } from "./shared.js";
import { failure } from "../scope-refusal.js";

/** The request handler for assets and fonts: `GET`/`POST /api/assets` and `GET`/`POST /api/fonts`; returns true when it handled the request. */
export function createAssetsApi(opts: EditApiOptions) {
  const st = editState(opts);

  /** Asset drop (#296) "Add to <folder>": write the file only, as its own session step. */
  async function handleAddAsset(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let asset: PreparedAsset;
    try {
      let raw: unknown;
      try {
        raw = JSON.parse(await readBody(req, MAX_EDIT_BODY));
      } catch (e) {
        throw e instanceof BadRequest ? e : new BadRequest("Body must be JSON: { name, mediaType, data }");
      }
      asset = prepareAsset(opts.root, parseAssetUpload(raw));
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: (e as Error).message });
    }
    if (st.busy || isEditRunning(opts.root) || opts.session?.isBusy()) {
      return sendJson(res, 409, { ok: false, error: "An edit is still running. Wait for it to finish, then add the file." });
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
      try {
        await writeAsset(opts.root, asset);
      } catch (e) {
        return sendJson(res, e instanceof AssetError ? 409 : 500, { ok: false, error: (e as Error).message });
      }
      if (session) await checkpoint(session, { kind: "manual", summary: `Added ${asset.path}` }).catch(() => undefined);
      sendJson(res, 200, { ok: true, path: asset.path, folder: asset.folder });
    } finally {
      st.busy = false;
    }
  }

  /** Font library (#341): add a font + `--font-<name>` token to the tokens file, as a design-system step. */
  async function handleAddFont(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let font: ReturnType<typeof parseAddFont>;
    let route: string | undefined;
    try {
      let raw: unknown;
      try {
        raw = JSON.parse(await readBody(req, ADD_FONT_BODY_MAX));
      } catch (e) {
        throw e instanceof BadRequest ? e : new BadRequest("Body must be JSON: { source, family }");
      }
      font = parseAddFont(raw);
      route = parseRoute((raw as Record<string, unknown> | null)?.route);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: (e as Error).message, reason: "invalid-request" });
    }
    if (st.busy || isEditRunning(opts.root) || opts.session?.isBusy()) {
      return sendJson(res, 409, { ok: false, error: "An edit is still running. Wait for it to finish, then add the font.", reason: "busy" });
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
        result = await addFont(opts.root, font);
      } catch (e) {
        if (e instanceof FontError) return sendJson(res, 422, { ok: false, error: e.message, reason: "font-refused" });
        throw e;
      }
      const prompt = fontStepPrompt(result);
      // The project had it already: nothing changed, so there is no step.
      if (!result.files.length) return sendJson(res, 200, { ok: true, ...result, message: prompt });
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, {
            kind: "tokens",
            prompt,
            summary: `Added ${result.token} to ${result.tokensFile}`,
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
    if (path === "/api/assets") {
      if (req.method === "GET") {
        try {
          sendJson(res, 200, detectAssetsFolder(opts.root));
        } catch (e) {
          sendJson(res, 400, { error: (e as Error).message });
        }
      } else if (req.method === "POST") {
        void handleAddAsset(req, res).catch((e) => {
          if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message }));
        });
      } else {
        res.writeHead(405, { allow: "GET, POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use GET or POST" }));
      }
      return true;
    }
    if (path === "/api/fonts") {
      if (req.method === "GET") {
        sendJson(res, 200, { fonts: searchFonts(new URL(req.url ?? "/", "http://x").searchParams.get("q") ?? "") });
      } else if (req.method === "POST") {
        void handleAddFont(req, res).catch((e) => {
          if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message }));
        });
      } else {
        res.writeHead(405, { allow: "GET, POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use GET or POST" }));
      }
      return true;
    }
    return false;
  };
}
