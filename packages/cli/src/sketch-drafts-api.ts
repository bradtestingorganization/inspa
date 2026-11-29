/**
 * "Make this" on the canvas (#449, master doc › Product features › Explore without Figma, P0-12; E06 › OV-12):
 * the designer selects sketch marks and notes and asks for a lo-fi draft built from the project's own components.
 *
 *   GET  /api/sketch-drafts/library                 → { components: [{ name, importPath, textProp? }] }
 *   POST /api/sketch-drafts { marks, name?, takes? } → { ok, name, takes, files, intent, sketch }
 *
 * `marks` are the selected sketch marks and notes in canvas px, core's `SketchMark` shapes:
 * `{ kind: "box", x, y, w, h }`, `{ kind: "arrow", from, to }`, `{ kind: "pen", points }`,
 * `{ kind: "note", at, text }`. `takes` is 1 (the default) or up to 3 ("×3"). `name` is the draft's name
 * (a draft folder name, default `sketch`).
 *
 * The library is core's `sketchLibrary` (the shared components, imported from their own files), and the takes are
 * core's `sketchDraft`: deterministic, no agent, every gap a spacing token. A project with no component library
 * (P0-12, #656) builds from the inspa starter kit instead (`exploreStarterSketchDraft`, #499): each take imports
 * `./kit/...`, and the kit travels with the draft. The reply carries each take's code, the draft's files relative to
 * its folder (`A.tsx`, `A.module.css`, `kit/...`) and its intent record.
 *
 * The result is kept (#656, OV-12 / FR-16): each take becomes one lo-fi explore draft on
 * `refs/inspa/explore/<session>` (core `createExploreDraft`), so x3 gives three explore drafts beside each other and
 * one take (the default, Decisions › "Defaults") gives one. Their records are the reply's `explore`. Nothing touches
 * the working tree or the session branch; with no design session open, nothing is kept and `explore` is empty. The
 * marks stay in the canvas document either way.
 *
 * Refusals are plain sentences with no file or git words (explore projects show them as they are): 400
 * `invalid-request` for a malformed body, 422 `nothing-to-make` when the selection has no box.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  createExploreDraft,
  isDraftName,
  MAX_SKETCH_TAKES,
  type Session,
  sketchDraft,
  SketchDraftError,
  sketchLibrary,
  sketchTakeFiles,
  type SketchMark,
  type SketchPoint,
} from "@inspa/core";
import type { ExploreDraftRecord } from "@inspa/protocol";
import type { EditApiOptions } from "./edit-api.js";
import { EXPLORE_KIT_DIR, exploreStarterSketchDraft } from "./prototypes.js";
import { BadRequest, readBody, sendJson } from "./edit-routes/shared.js";

export const SKETCH_DRAFTS_PATH = "/api/sketch-drafts";
/** Most marks one "make this" takes (a canvas sketch keeps at most 200). */
export const MAX_SKETCH_MARKS = 200;
/** Most points one freehand stroke sends. */
export const MAX_STROKE_POINTS = 2000;
/** Longest note text, in characters. */
export const MAX_NOTE_TEXT = 300;
/** Canvas coordinates beyond this are not a sketch. */
const MAX_COORD = 1_000_000;

const coord = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= MAX_COORD;

function point(v: unknown, what: string): SketchPoint {
  const p = v as { x?: unknown; y?: unknown } | null;
  if (!p || typeof p !== "object" || !coord(p.x) || !coord(p.y)) throw new BadRequest(`${what} must be a point { x, y }`);
  return { x: p.x, y: p.y };
}

/** One mark from the request, checked and copied (unknown fields dropped). */
function mark(v: unknown, i: number): SketchMark {
  const m = v as Record<string, unknown> | null;
  const what = `marks[${i}]`;
  if (!m || typeof m !== "object" || Array.isArray(m)) throw new BadRequest(`${what} must be a mark`);
  switch (m.kind) {
    case "box":
      if (!coord(m.x) || !coord(m.y) || !coord(m.w) || !coord(m.h) || m.w <= 0 || m.h <= 0)
        throw new BadRequest(`${what} must be a box { x, y, w, h } with a size`);
      return { kind: "box", x: m.x, y: m.y, w: m.w, h: m.h };
    case "arrow":
      return { kind: "arrow", from: point(m.from, `${what}.from`), to: point(m.to, `${what}.to`) };
    case "pen": {
      if (!Array.isArray(m.points) || m.points.length > MAX_STROKE_POINTS)
        throw new BadRequest(`${what}.points must be a list of at most ${MAX_STROKE_POINTS} points`);
      return { kind: "pen", points: m.points.map((p, j) => point(p, `${what}.points[${j}]`)) };
    }
    case "note":
      if (typeof m.text !== "string" || m.text.length > MAX_NOTE_TEXT) throw new BadRequest(`${what}.text must be text of at most ${MAX_NOTE_TEXT} characters`);
      return { kind: "note", at: point(m.at, `${what}.at`), text: m.text };
    default:
      throw new BadRequest(`${what}.kind must be box, arrow, pen or note`);
  }
}

export interface SketchDraftRequest {
  marks: SketchMark[];
  name?: string;
  takes?: number;
}

/** The body of `POST /api/sketch-drafts`, checked. Throws `BadRequest` with a sentence the designer can read. */
export function parseSketchDraftRequest(raw: unknown): SketchDraftRequest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BadRequest("Body must be a JSON object");
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.marks) || o.marks.length === 0) throw new BadRequest("Select the sketch to make: marks must be a list");
  if (o.marks.length > MAX_SKETCH_MARKS) throw new BadRequest(`That sketch has more than ${MAX_SKETCH_MARKS} marks. Select part of it`);
  const out: SketchDraftRequest = { marks: o.marks.map(mark) };
  if (o.name !== undefined) {
    if (!isDraftName(o.name)) throw new BadRequest("name must be lower-case letters, digits and hyphens");
    out.name = o.name;
  }
  if (o.takes !== undefined) {
    if (typeof o.takes !== "number" || !Number.isInteger(o.takes) || o.takes < 1 || o.takes > MAX_SKETCH_TAKES) {
      throw new BadRequest(`takes must be 1 to ${MAX_SKETCH_TAKES}`);
    }
    out.takes = o.takes;
  }
  return out;
}

export function createSketchDraftsApi(opts: EditApiOptions) {
  async function currentSession(): Promise<Session | undefined> {
    try {
      return await opts.session?.ensure();
    } catch {
      return undefined;
    }
  }

  /**
   * Keep each take as one lo-fi explore draft: `name` for a single take, `name-a`, `name-b`, ... for x3. Each one is a
   * one-take screen draft: its take is `A.tsx` (take B's `B.module.css` becomes `A.module.css`, its import with it),
   * so once made real it is listed and served like any draft, and Make it real onto a route takes it by default. The
   * take it was stays in its ask (`... (take B)`), which is what a pick reads. Plus, from the starter kit, the kit.
   */
  async function keepAsExploreDrafts(name: string, draft: ReturnType<typeof sketchDraft>, files: Record<string, string>): Promise<ExploreDraftRecord[]> {
    const s = await currentSession();
    if (!s) return [];
    const kit = Object.entries(files).filter(([f]) => f.startsWith(`${EXPLORE_KIT_DIR}/`));
    const asked = draft.intent.asked ?? "make this";
    const out: ExploreDraftRecord[] = [];
    for (const t of draft.takes) {
      const own: Record<string, string> = Object.fromEntries(kit);
      let code = files[`${t.letter}.tsx`] ?? t.source.code;
      const css = t.source.cssFile ? files[t.source.cssFile] : undefined;
      if (t.source.cssFile && css !== undefined) {
        const cssA = t.source.cssFile.replace(/^[A-Z]\./, "A.");
        code = code.replace(`"./${t.source.cssFile}"`, `"./${cssA}"`);
        own[cssA] = css;
      }
      own["A.tsx"] = code;
      const many = draft.takes.length > 1;
      out.push(
        await createExploreDraft(opts.root, s.id, {
          name: many ? `${name}-${t.letter.toLowerCase()}` : name,
          intent: {
            asked: many ? `${asked} (take ${t.letter})` : asked,
            ...(draft.intent.by ? { by: draft.intent.by } : {}),
            references: draft.intent.references,
          },
          fidelity: "lo-fi",
          files: own,
        }),
      );
    }
    return out;
  }

  async function handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    if (path === `${SKETCH_DRAFTS_PATH}/library`) {
      if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "Use GET", reason: "invalid-request" });
      return sendJson(res, 200, { components: sketchLibrary(opts.root) });
    }
    if (path !== SKETCH_DRAFTS_PATH) return sendJson(res, 404, { ok: false, error: `No route ${path}` });
    if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "Use POST", reason: "invalid-request" });
    let request: SketchDraftRequest;
    try {
      let raw: unknown;
      try {
        raw = JSON.parse(await readBody(req));
      } catch {
        throw new BadRequest("Body must be JSON");
      }
      request = parseSketchDraftRequest(raw);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e instanceof BadRequest ? e.message : "Bad request", reason: "invalid-request" });
    }
    const name = request.name ?? "sketch";
    try {
      const library = sketchLibrary(opts.root);
      const takes = request.takes ? { takes: request.takes } : {};
      // No component library: the starter kit (P0-12), never a 422.
      const starter = library.length === 0 ? exploreStarterSketchDraft(opts.root, request.marks, { name, ...takes }) : undefined;
      const draft = starter ?? sketchDraft(opts.root, request.marks, library, { name, ...takes });
      const files = starter ? starter.files : sketchTakeFiles(draft);
      const explore = await keepAsExploreDrafts(name, draft, files);
      return sendJson(res, 200, {
        ok: true,
        name,
        takes: draft.takes.map((t, i) => ({
          letter: t.letter,
          summary: draft.intent.takes[i]?.summary ?? "",
          components: t.placements.map((p) => p.component),
          code: t.source.code,
          ...(t.source.cssFile ? { cssFile: t.source.cssFile, css: t.source.css ?? "" } : {}),
        })),
        files,
        intent: draft.intent,
        sketch: draft.sketch,
        library: starter ? "starter" : "repo",
        explore,
      });
    } catch (e) {
      if (e instanceof SketchDraftError) return sendJson(res, 422, { ok: false, error: e.message, reason: "nothing-to-make" });
      throw e;
    }
  }

  return function route(req: IncomingMessage, res: ServerResponse, path: string): boolean {
    if (path !== SKETCH_DRAFTS_PATH && !path.startsWith(`${SKETCH_DRAFTS_PATH}/`)) return false;
    handle(req, res, path).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: "Couldn't make a draft from that sketch. Try again.", reason: "sketch-failed" });
    });
    return true;
  };
}
