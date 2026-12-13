/**
 * "Make this" on the canvas (#449, master doc › Product features › Explore without Figma, P0-12; E06 › OV-12):
 * the designer selects sketch marks and notes and asks for a lo-fi draft built from the project's own components.
 *
 *   GET  /api/sketch-drafts/library                 → { components: [{ name, importPath, textProp? }] }
 *   POST /api/sketch-drafts { marks, name?, takes? } → { ok, name, takes, files, intent, sketch }
 *
 * `marks` are the selected sketch marks and notes in canvas px, core's `SketchMark` shapes:
 * `{ kind: "box", x, y, w, h }`, `{ kind: "arrow", from, to }`, `{ kind: "pen", points }`,
 * `{ kind: "note", at, text }` (a sticky note: an instruction, never drawn), `{ kind: "text", x, y, w, h, text }` (a drawn
 * text: text in the draft where it was drawn, or a box's label, #1795). `takes` is 1 (the default) or up to 3 ("×3"). `name` is the draft's name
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
 * Over a real screen (FR-19, OV-12 / FR-16, #775): `parent: { route, file }` names the screen the marks were drawn on.
 * With a design open and the screen's file in the project, each take starts from a copy of that screen (as
 * `exploreFromPrompt` seeds a prompt beside a screen) and the agent changes it as the marks ask (core
 * `screenSketchAsk`), instead of a blank lo-fi page; the explore drafts carry the parent, and Make it real onto the
 * route puts the pick back on that screen. The reply's `library` is `screen`, `takes` are each take's code. A screen
 * with no file falls back to the lo-fi takes, kept beside the screen, and the intent says so. With no design open,
 * a sketch over a screen is refused (409 `no-design`): there is nowhere to keep it.
 *
 * Refusals are plain sentences with no file or git words (explore projects show them as they are): 400
 * `invalid-request` for a malformed body, 422 `nothing-to-make` when the selection has no box.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import nodePath from "node:path";
import {
  createExploreDraft,
  ExploreDraftError,
  getAgentFor,
  readExploreDraft,
  screenSketchAsk,
  isDraftName,
  isFixturesName,
  MAX_SKETCH_TAKES,
  type Session,
  sketchDraft,
  SketchDraftError,
  sketchLibrary,
  sketchTakeFiles,
  stateBranchOf,
  type SketchMark,
  type SketchPoint,
  withOriginPage,
} from "@inspa/core";
import type { ExploreDraftRecord, ExploreParent } from "@inspa/protocol";
import type { EditApiOptions } from "./edit-api.js";
import { exploreFailure } from "./explore-drafts-api.js";
import { exploreFromPrompt } from "./explore-prompt.js";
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
    case "text":
      if (!coord(m.x) || !coord(m.y) || !coord(m.w) || !coord(m.h) || m.w < 0 || m.h < 0)
        throw new BadRequest(`${what} must be a text { x, y, w, h, text }`);
      if (typeof m.text !== "string" || m.text.length > MAX_NOTE_TEXT) throw new BadRequest(`${what}.text must be text of at most ${MAX_NOTE_TEXT} characters`);
      return { kind: "text", x: m.x, y: m.y, w: m.w, h: m.h, text: m.text };
    default:
      throw new BadRequest(`${what}.kind must be box, arrow, pen, note or text`);
  }
}

/** Folders a state's page is never looked for in. */
const SKIP_DIRS = new Set(["node_modules", "inspa", ".inspa", ".git", "dist", "build", ".next"]);

/**
 * DX-11 (#1539): the page file that draws frame state `state` of the screen at `route`. `sent` when it draws it (the
 * file the canvas found); else the one module under `src/` named for the screen (`/invoices` → `InvoicesPage.tsx`,
 * `Invoices.tsx`) whose code draws that state (core `stateBranchOf`). The canvas learns a screen's page from what it
 * draws, and a screen in its empty or error state may draw nothing from its own page file but shared components.
 * Undefined when none is found: the file sent stays.
 */
export function stateFileOf(root: string, route: string, state: string, sent?: string): string | undefined {
  const draws = (rel: string): boolean => {
    try {
      const text = readFileSync(nodePath.join(root, rel), "utf8");
      const b = stateBranchOf(text, state);
      return !!b && /<[A-Za-z]/.test(text.slice(b.start, b.end));
    } catch {
      return false;
    }
  };
  if (sent && draws(sent)) return sent;
  const last = route
    .split("/")
    .filter(Boolean)
    .pop()
    ?.toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  if (!last) return undefined;
  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 6 || found.length > 1) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(nodePath.join(root, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) walk(rel, depth + 1);
        continue;
      }
      const stem = /^(.+)\.(?:tsx|jsx)$/.exec(e.name)?.[1]?.toLowerCase();
      if (stem && (stem === last || stem === `${last}page`) && draws(rel)) found.push(rel);
    }
  };
  walk("src", 0);
  return found.length === 1 ? found[0] : undefined;
}

export interface SketchDraftRequest {
  marks: SketchMark[];
  name?: string;
  takes?: number;
  /** The real screen the marks were drawn over (FR-19). */
  parent?: ExploreParent;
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
  if (o.parent !== undefined && o.parent !== null) {
    const p = o.parent as Record<string, unknown>;
    const short = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 500;
    if (typeof p !== "object" || Array.isArray(p) || !short(p.route) || !p.route.startsWith("/") || (p.file !== undefined && !short(p.file)))
      throw new BadRequest("parent must be a screen { route, file?, state? }");
    // DX-11 (#1539): the frame state the screen is pinned to (empty, error, loading, a fixtures file), when not its default.
    if (p.state !== undefined && (typeof p.state !== "string" || !isFixturesName(p.state))) throw new BadRequest("parent.state must be a state name");
    out.parent = { route: p.route, ...(p.file !== undefined ? { file: p.file as string } : {}), ...(p.state ? { state: p.state as string } : {}) };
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
  async function keepAsExploreDrafts(
    name: string,
    draft: ReturnType<typeof sketchDraft>,
    files: Record<string, string>,
    parent?: ExploreParent,
  ): Promise<ExploreDraftRecord[]> {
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
          ...(parent ? { parent } : {}),
          fidelity: "lo-fi",
          files: own,
        }),
      );
    }
    return out;
  }

  /** True when `file` is a file inside the project folder. */
  function fileInProject(file: string): boolean {
    const top = nodePath.resolve(opts.root);
    const abs = nodePath.resolve(top, file);
    const rel = nodePath.relative(top, abs);
    return !!rel && !rel.startsWith("..") && !nodePath.isAbsolute(rel) && existsSync(abs);
  }

  /**
   * "Make this" over a real screen: each take starts from the screen's file and the agent changes it where the marks
   * are, kept as explore drafts beside the screen (`exploreFromPrompt` with the parent). Throws `ExploreDraftError`.
   */
  async function overScreen(res: ServerResponse, request: SketchDraftRequest, name: string, parent: ExploreParent & { file: string }): Promise<void> {
    const ask = screenSketchAsk(request.marks);
    const s = await currentSession();
    if (!s) return sendJson(res, 409, { ok: false, error: "Open a design first to make this over a screen.", reason: "no-design" });
    const agent = typeof opts.agent === "function" ? opts.agent() : (opts.agent ?? getAgentFor(opts.root, "edit"));
    const takes = request.takes ?? 1;
    const explore = await exploreFromPrompt(opts.root, s.id, { prompt: ask.prompt, asked: ask.asked, name, takes, parent, fidelity: "lo-fi" }, agent);
    const files: Record<string, string> = {};
    const out: Array<{ letter: string; summary: string; components: string[]; code: string }> = [];
    for (const [i, record] of explore.entries()) {
      const letter = String.fromCharCode(65 + i);
      const found = await readExploreDraft(opts.root, s.id, record.id);
      const code = found?.files.get("A.tsx")?.toString("utf8") ?? "";
      files[`${letter}.tsx`] = code;
      out.push({ letter, summary: `From the screen ${parent.route}, changed as the sketch asks`, components: [], code });
    }
    return sendJson(res, 200, {
      ok: true,
      name,
      takes: out,
      files,
      intent: {
        draft: name,
        status: "sketch",
        references: explore[0]?.intent.references ?? [],
        asked: ask.asked,
        takes: out.map((t) => ({ letter: t.letter, summary: t.summary })),
        offSystem: [],
      },
      sketch: ask.sketch,
      library: "screen",
      explore,
    });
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
    // SR-8: over a screen, the page that draws it (when the client named none), so its draft can replace that page.
    const origin = withOriginPage(opts.root, request.parent) ?? undefined;
    // DX-11: pinned to a state, the take starts from the file that draws that state, when the one sent doesn't.
    const stateFile = origin?.state ? stateFileOf(opts.root, origin.route, origin.state, origin.file) : undefined;
    const parent = origin && stateFile ? { ...origin, file: stateFile } : origin;
    const screenFile = parent?.file && fileInProject(parent.file) ? parent.file : undefined;
    if (parent && screenFile) {
      try {
        return await overScreen(res, request, name, { ...parent, file: screenFile });
      } catch (e) {
        if (e instanceof SketchDraftError) return sendJson(res, 422, { ok: false, error: e.message, reason: "nothing-to-make" });
        if (e instanceof ExploreDraftError) {
          const { status, body } = exploreFailure(e);
          return sendJson(res, status, body);
        }
        throw e;
      }
    }
    try {
      const library = sketchLibrary(opts.root);
      const takes = request.takes ? { takes: request.takes } : {};
      // No component library: the starter kit (P0-12), never a 422.
      const starter = library.length === 0 ? exploreStarterSketchDraft(opts.root, request.marks, { name, ...takes }) : undefined;
      const built = starter ?? sketchDraft(opts.root, request.marks, library, { name, ...takes });
      // A screen with no file to start from: the lo-fi takes, beside the screen, and the intent says why.
      const draft = parent
        ? {
            ...built,
            intent: {
              ...built.intent,
              references: [...built.intent.references, `screen ${parent.route} has no file to start from, so this started from a blank page`],
            },
          }
        : built;
      const files = starter ? starter.files : sketchTakeFiles(draft);
      const explore = await keepAsExploreDrafts(name, draft, files, parent);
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
