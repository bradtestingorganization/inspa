/**
 * A draft's drawing, read and saved where the master doc says drafts live (#1150; E16 › DR-1, DR-7 "Stored"):
 *
 *   GET /api/draft-scene[?frame=<id>]   → { scene: SceneJson | null, where: "folder" | "explore", warning? }
 *   PUT /api/draft-scene  { scene, frame? } → { ok: true, where }
 *
 * No `frame` is the canvas-level scene; a `frame` is one draft frame's own scene. Where it goes is core's
 * `draft-scene.ts`: a project with no git history keeps it in its own folder (`inspa/canvas.json`), a repo design on
 * the session's explore ref (`refs/inspa/explore/<session>`), so `git status` stays clean. The body is checked against
 * `@inspa/protocol`'s scene schema (`sceneFromJson`); a refusal is a plain sentence.
 */
import { execFile } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { DraftSceneError, readDraftScene, type SceneHome, writeDraftScene } from "@inspa/core";
import type { EditApiOptions } from "./edit-api.js";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody, sendJson } from "./http.js";
import { projectsRoot } from "./launcher/clone.js";

export const DRAFT_SCENE_PATH = "/api/draft-scene";
/** A 2,000-layer scene is well under this (E16 budgets). */
export const MAX_SCENE_BYTES = 8 * 1024 * 1024;

const gitOut = (root: string, args: string[]): Promise<string | undefined> =>
  new Promise((resolve) => execFile("git", args, { cwd: root }, (err, out) => resolve(err ? undefined : String(out).trim())));

/**
 * A draft with no repo (Terms › Draft): a folder with no git, or one inspa started in the projects folder
 * (`~/Inspa/<name>`, `projectsRoot()`; Start from zero commits it locally) that was never connected to a remote.
 */
async function isNoRepoDraft(root: string): Promise<boolean> {
  if ((await gitOut(root, ["rev-parse", "--is-inside-work-tree"])) !== "true") return true;
  const rel = path.relative(projectsRoot(), path.resolve(root));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
  return (await gitOut(root, ["remote"])) === "";
}

export function createDraftSceneApi(opts: EditApiOptions) {
  async function home(): Promise<SceneHome> {
    if (await isNoRepoDraft(opts.root)) return { kind: "folder", dir: opts.root };
    if (!opts.session) throw new DraftSceneError("Drawings need a design open on this project.");
    let id: string;
    try {
      id = (await opts.session.ensure()).id;
    } catch {
      throw new DraftSceneError("Drawings need a design open on this project.");
    }
    return { kind: "explore", root: opts.root, sessionId: id };
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    if (method === "GET" || method === "HEAD") {
      const frame = new URL(req.url ?? DRAFT_SCENE_PATH, "http://127.0.0.1").searchParams.get("frame") ?? undefined;
      const where = await home();
      const got = await readDraftScene(where, frame);
      return sendJson(res, 200, { scene: got.scene, where: where.kind, ...(got.warning ? { warning: got.warning } : {}) });
    }
    if (method !== "PUT" && method !== "POST") return sendJson(res, 405, { ok: false, error: "Use GET to read a drawing or PUT to save one." });
    let input: unknown;
    try {
      input = await readJsonBody(req, { maxBytes: MAX_SCENE_BYTES });
    } catch (e) {
      return sendJson(res, bodyErrorStatus(e), {
        ok: false,
        error: e instanceof BodyTooLargeError ? "That drawing is too big to save in one go." : "Send the drawing as JSON: { scene, frame? }.",
      });
    }
    const body = input && typeof input === "object" && !Array.isArray(input) ? (input as { scene?: unknown; frame?: unknown }) : undefined;
    if (!body || body.scene === undefined) return sendJson(res, 400, { ok: false, error: "Send the drawing as JSON: { scene, frame? }." });
    if (body.frame !== undefined && typeof body.frame !== "string") return sendJson(res, 400, { ok: false, error: "A draft frame is named by its id." });
    const where = await home();
    await writeDraftScene(where, body.scene, body.frame);
    return sendJson(res, 200, { ok: true, where: where.kind });
  }

  return function route(req: IncomingMessage, res: ServerResponse, path: string): boolean {
    if (path !== DRAFT_SCENE_PATH) return false;
    handle(req, res).catch((e: unknown) => {
      if (res.headersSent) return;
      if (e instanceof DraftSceneError) return sendJson(res, 400, { ok: false, error: e.message });
      sendJson(res, 500, { ok: false, error: "Couldn't save or read the drawing. Try again." });
    });
    return true;
  };
}
