/**
 * A draft's drawing, read and saved where the master doc says drafts live (#1150; E16 › DR-1, DR-7 "Stored"):
 *
 *   GET /api/draft-scene[?frame=<id>]   → { scene: SceneJson | null, where: "folder" | "explore", warning? }
 *   PUT /api/draft-scene  { scene, frame? } → { ok: true, where }
 *   GET  /api/draft-scene/motion[?frame=<id>]          → { motion: { <layer>: DraftMotion }, where }
 *   POST /api/draft-scene/motion { layer, patch, frame? } → { ok: true, motion: DraftMotion | null, where }
 *
 * Motion (#1600, DX-13): the inspector's Motion section (MO-1) sends a draft element the same change it sends a screen
 * (MO-2's `{ transition?, states? }`, plus `enter`); it is kept in the same canvas document, next to the scene.
 *
 * No `frame` is the canvas-level scene; a `frame` is one draft frame's own scene. Where it goes is core's
 * `draft-scene.ts`: a project with no git history keeps it in its own folder (`inspa/canvas.json`), a repo design on
 * the session's explore ref (`refs/inspa/explore/<session>`), so `git status` stays clean. The body is checked against
 * `@inspa/protocol`'s scene schema (`sceneFromJson`); a refusal is a plain sentence.
 *
 *   POST /api/draft-scene/make-real  { frame?, screen?, format?, allowAbsolute?, dryRun?, replace? }
 *     → { ok: true, files, screens, offToken, untidy, left }
 *
 * Make it real from the scene (#1085, E16 › DR-9): core's `makeRealFromScene` writes each top-level frame as one TSX
 * (or HTML/CSS) file under `inspa/drafts/`, with the project's tokens; Tidy runs on every Free frame and the reply lists
 * the frames it couldn't convert and every off-token value. `dryRun` returns the code without writing it. A file that
 * is already there is code now (one way: scene to code, once), so it is never overwritten unless `replace` says so.
 * The frame's stored motion (`readDraftMotion`, #1805) goes with it: HTML/CSS gets each layer's transition and state
 * rules beside its class rule, TSX a sibling CSS module.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  DraftSceneError,
  discoverTokens,
  loadConfig,
  MakeRealError,
  makeRealFromScene,
  readDraftMotion,
  readDraftScene,
  type SceneHome,
  writeDraftMotion,
  writeDraftScene,
} from "@inspa/core";
import { sceneFromJson } from "@inspa/protocol";
import type { EditApiOptions } from "./edit-api.js";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody, sendJson } from "./http.js";
import { projectsRoot } from "./launcher/clone.js";

export const DRAFT_SCENE_PATH = "/api/draft-scene";
export const DRAFT_MOTION_PATH = "/api/draft-scene/motion";
const MAX_MOTION_BYTES = 64 * 1024;
export const MAKE_REAL_PATH = "/api/draft-scene/make-real";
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

  async function handleMotion(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    if (method === "GET" || method === "HEAD") {
      const frame = new URL(req.url ?? DRAFT_MOTION_PATH, "http://127.0.0.1").searchParams.get("frame") ?? undefined;
      const where = await home();
      return sendJson(res, 200, { motion: await readDraftMotion(where, frame), where: where.kind });
    }
    if (method !== "POST") return sendJson(res, 405, { ok: false, error: "Use GET to read a draft's motion or POST to change it." });
    const usage = "Send the change as JSON: { layer, patch: { transition?, states? }, frame? }.";
    let input: unknown;
    try {
      input = await readJsonBody(req, { maxBytes: MAX_MOTION_BYTES });
    } catch (e) {
      return sendJson(res, bodyErrorStatus(e), { ok: false, error: usage });
    }
    const body = input && typeof input === "object" && !Array.isArray(input) ? (input as { layer?: unknown; patch?: unknown; frame?: unknown }) : undefined;
    if (!body || typeof body.layer !== "string" || body.patch === undefined) return sendJson(res, 400, { ok: false, error: usage });
    if (body.frame !== undefined && typeof body.frame !== "string") return sendJson(res, 400, { ok: false, error: "A draft frame is named by its id." });
    const where = await home();
    const motion = await writeDraftMotion(where, body.layer, body.patch, body.frame);
    return sendJson(res, 200, { ok: true, motion, where: where.kind });
  }

  /** The project's tokens for Tidy's gaps and padding; none (a draft with no system) is fine. */
  function tokens(): Array<{ name: string; value: string }> {
    try {
      return discoverTokens(opts.root, loadConfig(opts.root)).tokens;
    } catch {
      return [];
    }
  }

  async function makeReal(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "Use POST to make a drawing real." });
    let input: unknown;
    try {
      input = await readJsonBody(req, { maxBytes: 64 * 1024 });
    } catch (e) {
      return sendJson(res, bodyErrorStatus(e), { ok: false, error: "Send JSON: { frame?, screen?, format?, dryRun? }." });
    }
    const body = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
    const str = (k: string) => (body[k] === undefined || typeof body[k] === "string" ? (body[k] as string | undefined) : null);
    const frame = str("frame");
    const screen = str("screen");
    if (frame === null || screen === null) return sendJson(res, 400, { ok: false, error: "A draft frame and a screen are named by their ids." });
    if (body.format !== undefined && body.format !== "tsx" && body.format !== "html") {
      return sendJson(res, 400, { ok: false, error: "Make it real writes tsx or html." });
    }
    const where = await home();
    const got = await readDraftScene(where, frame);
    if (!got.scene) return sendJson(res, 400, { ok: false, error: "Nothing to make real yet: draw a frame first." });
    // The drawn layers' hover, press, focus and enter states reach the code too (MO-4, DX-13).
    const motion = await readDraftMotion(where, frame);
    const out = makeRealFromScene(sceneFromJson(got.scene), {
      motion,
      format: body.format as "tsx" | "html" | undefined,
      allowAbsolute: body.allowAbsolute === true,
      ...(screen !== undefined ? { screen } : {}),
      tokens: tokens(),
    });
    const report = { screens: out.screens, offToken: out.offToken, untidy: out.untidy, left: out.left };
    if (body.dryRun === true) return sendJson(res, 200, { ok: true, dryRun: true, files: out.files, ...report });
    const root = path.resolve(opts.root);
    const targets = out.files.map((f) => ({ ...f, abs: path.resolve(root, f.path) }));
    for (const f of targets) {
      if (!f.abs.startsWith(root + path.sep)) return sendJson(res, 400, { ok: false, error: "That screen can't be written there." });
    }
    const taken = targets.filter((f) => existsSync(f.abs));
    if (taken.length && body.replace !== true) {
      return sendJson(res, 409, {
        ok: false,
        error: `${taken.map((f) => f.path).join(", ")} is already code. Edit it as code, or make it real again to replace it.`,
        files: taken.map((f) => f.path),
      });
    }
    for (const f of targets) {
      await mkdir(path.dirname(f.abs), { recursive: true });
      await writeFile(f.abs, f.content, "utf8");
    }
    return sendJson(res, 200, { ok: true, files: out.files.map((f) => f.path), ...report });
  }

  return function route(req: IncomingMessage, res: ServerResponse, path: string): boolean {
    if (path === MAKE_REAL_PATH) {
      makeReal(req, res).catch((e: unknown) => {
        if (res.headersSent) return;
        if (e instanceof DraftSceneError || e instanceof MakeRealError) return sendJson(res, 400, { ok: false, error: e.message });
        sendJson(res, 500, { ok: false, error: "Couldn't make the drawing real. Try again." });
      });
      return true;
    }
    if (path !== DRAFT_SCENE_PATH && path !== DRAFT_MOTION_PATH) return false;
    (path === DRAFT_MOTION_PATH ? handleMotion(req, res) : handle(req, res)).catch((e: unknown) => {
      if (res.headersSent) return;
      if (e instanceof DraftSceneError) return sendJson(res, 400, { ok: false, error: e.message });
      sendJson(res, 500, { ok: false, error: "Couldn't save or read the drawing. Try again." });
    });
    return true;
  };
}
