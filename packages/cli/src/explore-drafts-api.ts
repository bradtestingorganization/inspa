/**
 * Explore drafts over the local API (#656, master doc › Product features › Explore without Figma; E15 › FR-19): the
 * designer's loose work beside a screen, kept on `refs/inspa/explore/<session>` by core's `explore-drafts.ts` and
 * never in the working tree, the session branch or a hand-off until Make it real.
 *
 *   GET    /api/explore-drafts                       → { drafts: ExploreDraftRecord[] }
 *   GET    /api/explore-drafts?sessions=all          → { session, drafts: (ExploreDraftRecord & { session })[] }
 *                                                      (every session's explore drafts, the most recently changed
 *                                                      session first; `session` is the current one; DX-12)
 *   POST   /api/explore-drafts { intent, files, ... } → { ok, draft }
 *   POST   /api/explore-drafts { prompt, takes?, ... } → { ok, explore: ExploreDraftRecord[] }
 *                                                      (the agent makes it in a scratch copy, P0-12, #721)
 *   GET    /api/explore-drafts/<id>                  → { draft, files: { "A.tsx": "..." } }
 *   GET    /api/explore-drafts/<id>/render           → { ok, draft, fidelity, takes, pages, files, folder, changed, check }
 *                                                      (copies it out to `.inspa/explore/<session>--<id>--<version>/`, #721)
 *   POST   /api/explore-drafts/<id>/files { files }  → { ok, draft }   (adds or replaces files: a new take, #721)
 *   POST   /api/explore-drafts/<id>/prompt { prompt, takes?, name? } → { ok, explore: ExploreDraftRecord[] }
 *                                                      (a prompt on an explore draft: the agent starts from it and
 *                                                      keeps new explore drafts beside it; it never changes, #721)
 *   DELETE /api/explore-drafts/<id>                  → { ok, id, ids }   (throws it away: one change to the ref)
 *   DELETE /api/explore-drafts?set=<name>            → { ok, set, ids }  (a whole set: the takes of one ask, or the
 *                                                      options that lost pick <name>, in one change; DX-6)
 *   POST   /api/explore-drafts/<id>/restore          → { ok, draft }   (undoes a delete)
 *   POST   /api/explore-drafts/_restore { ids }      → { ok, drafts }  (undoes a throw-away of several, in one change;
 *                                                      `_restore` can't be a draft's id)
 *   POST   /api/explore-drafts/<id>/pick { losers, why?, reasons?, name? }
 *                                                    → { ok, winner, rejected, intent }
 *   POST   /api/explore-drafts/<id>/bring-back      → { ok, name, option, step }   (DX-9: an option that lost a pick is a
 *                                                      candidate again; one History step, "Brought back B · plans")
 *   POST   /api/explore-drafts/<id>/pick-instead { why?, reasons? } → { ok, name, option, instead, step }
 *                                                      (DX-9: re-runs the pick as one step, "Picked B instead of A")
 *   POST   /api/explore-drafts/<id>/make-real { to: "draft", name? } | { to: "route", take?, file?, route? }
 *                                                    → { ok, made: { id, to, name?, page?, files, step, cleared } }
 *
 * Every route works on the current design session's explore ref (`opts.session`, started when needed). DX-12: the
 * routes on one draft or set (read, render, throw away, restore, pick, make-real) take `?session=<id>` to work on an
 * earlier session's explore draft on that session's own ref; a pick or Make it real is still a step of the current
 * session. Make it real
 * is one session step, so History's Undo takes the files back out of the project; the next call here then puts the
 * explore draft back on the ref (core's `reconcileMadeReal`), and Redo clears it again.
 *
 * Refusals are plain sentences with no git words (SY-3: explore projects never show them): core's
 * `ExploreDraftError` messages are written for the designer and are passed on only when they hold none; anything
 * else (a raw `git ... failed`) becomes one fixed sentence. 400 `invalid-request`, 404 `not-found`, 409 `taken` or
 * `busy`, 422 `no-history` (no session, or a folder with no history yet), 500 `explore-failed`.
 */
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  applyExploreStep,
  createExploreDraft,
  deleteExploreDraft,
  deleteExploreDrafts,
  exploreSetIds,
  checkExploreDraft,
  type ExploreCheck,
  type ExploreCopy,
  ExploreDraftError,
  getAgentFor,
  isDraftName,
  listAllExploreDrafts,
  listExploreDrafts,
  exploreRef,
  makeExploreDraftReal,
  materializeExploreDraft,
  pickExploreDraft,
  planBringBack,
  planPickInstead,
  reconcileExploreSteps,
  type ExplorePickInput,
  type ExplorePickTrail,
  pickMetricNote,
  checkpoint,
  handEditedFiles,
  HTML_TAKE_FILE,
  htmlTakePageUrl,
  htmlTakeTarget,
  readExploreDraft,
  reconcileMadeReal,
  restoreExploreDraft,
  restoreExploreDrafts,
  stateBranchOf,
  writeExploreDraftFiles,
  type ExploreDraftInput,
  type MakeItRealTarget,
  type Session,
  withOriginPage,
  DRAFT_SHOT_VIEWPORT,
  pickTrailOfWinner,
  playwrightScreenshotter,
  type Screenshotter,
  sharedScreenshotBrowser,
  writeExploreTakeShot,
} from "@inspa/core";
import { FIDELITIES, type Fidelity, pickExploreDraftCommand, restoreExploreDraftsCommand } from "@inspa/protocol";
import { FRAME_STATE_PARAM } from "@inspa/protocol/overlay/constants";
import type { EditApiOptions } from "./edit-api.js";
import { exploreFromPrompt, type ExplorePromptInput, MAX_EXPLORE_PROMPT_TAKES } from "./explore-prompt.js";
import { BadRequest, readBody, sendJson } from "./edit-routes/shared.js";
import { applyStep, applyVariantInstead, isVariantPickOption, nextStep, planVariantPickInstead } from "@inspa/core";

export const EXPLORE_DRAFTS_PATH = "/api/explore-drafts";
/** Most files one explore draft sends. */
export const MAX_EXPLORE_FILES = 100;
/** Longest file one explore draft sends, in characters. */
export const MAX_EXPLORE_FILE = 1_000_000;
const MAX_ASKED = 2000;
const MAX_REFERENCES = 50;

/** Words the app never shows unless "I ship code" is on (master doc › Terms; Decisions › "No git words"). */
const GIT_WORDS = /\b(?:git|commits?|branch(?:es)?|push(?:ed)?|pull(?:ed)?|merges?|rebase|diffs?|refs?|HEAD|PRs?|pull requests?|worktrees?)\b/i;

/** True when `text` holds a word the app does not say to a designer. */
export function hasGitWords(text: string): boolean {
  return GIT_WORDS.test(text);
}

const FAILED = "Couldn't change the explore drafts. Try again.";

const STATUS: Record<ExploreDraftError["code"], number> = { "bad-input": 400, "not-found": 404, taken: 409, busy: 409, "no-history": 422 };
const REASON: Record<ExploreDraftError["code"], string> = {
  "bad-input": "invalid-request",
  "not-found": "not-found",
  taken: "taken",
  busy: "busy",
  "no-history": "no-history",
};

/** The reply for an error: a designer's sentence, never a raw git message. */
export function exploreFailure(e: unknown): { status: number; body: { ok: false; error: string; reason: string } } {
  if (e instanceof BadRequest) return { status: 400, body: { ok: false, error: e.message, reason: "invalid-request" } };
  if (e instanceof ExploreDraftError) {
    const error = hasGitWords(e.message) ? FAILED : e.message;
    return { status: STATUS[e.code], body: { ok: false, error, reason: REASON[e.code] } };
  }
  return { status: 500, body: { ok: false, error: FAILED, reason: "explore-failed" } };
}

function text(v: unknown, what: string, max: number): string {
  if (typeof v !== "string" || v.length > max) throw new BadRequest(`${what} must be text of at most ${max} characters`);
  return v;
}

/** The body of `POST /api/explore-drafts`, checked. */
export function parseExploreDraftRequest(raw: unknown): ExploreDraftInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BadRequest("Body must be a JSON object");
  const o = raw as Record<string, unknown>;
  const intent = o.intent as Record<string, unknown> | undefined;
  if (!intent || typeof intent !== "object" || Array.isArray(intent)) throw new BadRequest("Say what was asked: intent must be { asked }");
  const asked = text(intent.asked, "intent.asked", MAX_ASKED).trim();
  if (!asked) throw new BadRequest("Say what was asked: intent.asked can't be empty");
  const out: ExploreDraftInput = { intent: { asked }, files: {} };
  if (intent.by !== undefined) out.intent.by = text(intent.by, "intent.by", 200);
  if (intent.references !== undefined) {
    if (!Array.isArray(intent.references) || intent.references.length > MAX_REFERENCES)
      throw new BadRequest(`intent.references must be a list of at most ${MAX_REFERENCES}`);
    out.intent.references = intent.references.map((r, i) => text(r, `intent.references[${i}]`, 2000));
  }
  if (o.name !== undefined) {
    if (!isDraftName(o.name)) throw new BadRequest("name must be lower-case letters, digits and hyphens");
    out.name = o.name;
  }
  if (o.fidelity !== undefined) {
    if (!(FIDELITIES as readonly unknown[]).includes(o.fidelity)) throw new BadRequest(`fidelity must be ${FIDELITIES.join(", ")}`);
    out.fidelity = o.fidelity as Fidelity;
  }
  if (o.parent !== undefined && o.parent !== null) {
    const p = o.parent as Record<string, unknown>;
    if (!p || typeof p !== "object" || Array.isArray(p) || typeof p.route !== "string" || !p.route.startsWith("/"))
      throw new BadRequest("parent must be a screen { route } or null");
    out.parent = { route: text(p.route, "parent.route", 500), ...(p.file !== undefined ? { file: text(p.file, "parent.file", 500) } : {}) };
  }
  const files = o.files as Record<string, unknown> | undefined;
  if (!files || typeof files !== "object" || Array.isArray(files)) throw new BadRequest("files must be an object of file name to text");
  const entries = Object.entries(files);
  if (entries.length === 0 || entries.length > MAX_EXPLORE_FILES) throw new BadRequest(`An explore draft holds 1 to ${MAX_EXPLORE_FILES} files`);
  const checked: Record<string, string> = {};
  entries.forEach(([f, v], i) => (checked[f] = text(v, `file ${i + 1}`, MAX_EXPLORE_FILE)));
  out.files = checked;
  return out;
}

/** The body of `POST /api/explore-drafts { prompt, takes?, name?, fidelity? }` (P0-12: the agent makes it), checked. */
export function parseExplorePromptRequest(raw: Record<string, unknown>): ExplorePromptInput {
  const prompt = text(raw.prompt, "prompt", MAX_ASKED).trim();
  if (!prompt) throw new BadRequest("Say what to make: prompt can't be empty");
  const out: ExplorePromptInput = { prompt };
  if (raw.takes !== undefined) {
    if (!Number.isInteger(raw.takes) || (raw.takes as number) < 1 || (raw.takes as number) > MAX_EXPLORE_PROMPT_TAKES)
      throw new BadRequest(`takes must be 1 to ${MAX_EXPLORE_PROMPT_TAKES}`);
    out.takes = raw.takes as number;
  }
  if (raw.name !== undefined) {
    if (!isDraftName(raw.name)) throw new BadRequest("name must be lower-case letters, digits and hyphens");
    out.name = raw.name;
  }
  if (raw.fidelity !== undefined) {
    if (!(FIDELITIES as readonly unknown[]).includes(raw.fidelity)) throw new BadRequest(`fidelity must be ${FIDELITIES.join(", ")}`);
    out.fidelity = raw.fidelity as Fidelity;
  }
  if (raw.by !== undefined) out.by = text(raw.by, "by", 200);
  if (raw.parent !== undefined && raw.parent !== null) {
    const p = raw.parent as Record<string, unknown>;
    if (!p || typeof p !== "object" || Array.isArray(p) || typeof p.route !== "string" || !p.route.startsWith("/"))
      throw new BadRequest("parent must be a screen { route } or null");
    out.parent = { route: text(p.route, "parent.route", 500), ...(p.file !== undefined ? { file: text(p.file, "parent.file", 500) } : {}) };
  }
  return out;
}

/** The body of `POST /api/explore-drafts/<id>/make-real`, checked. An empty body is `{ to: "draft" }`. */
export function parseMakeRealRequest(raw: unknown): MakeItRealTarget {
  if (raw === undefined || raw === null) return { to: "draft" };
  if (typeof raw !== "object" || Array.isArray(raw)) throw new BadRequest("Body must be a JSON object");
  const o = raw as Record<string, unknown>;
  if (o.to === undefined || o.to === "draft") {
    if (o.name === undefined) return { to: "draft" };
    if (!isDraftName(o.name)) throw new BadRequest("name must be lower-case letters, digits and hyphens");
    return { to: "draft", name: o.name };
  }
  if (o.to !== "route") throw new BadRequest('to must be "draft" or "route"');
  const t: MakeItRealTarget = { to: "route" };
  if (o.take !== undefined) {
    if (typeof o.take !== "string" || !/^[A-Z]$/.test(o.take)) throw new BadRequest("take must be one capital letter");
    t.take = o.take;
  }
  if (o.file !== undefined) t.file = text(o.file, "file", 500);
  if (o.route !== undefined) t.route = text(o.route, "route", 500);
  return t;
}

/**
 * The body of `POST /api/explore-drafts/<winner>/pick`, checked. The pick's name defaults to the winner's without its
 * take (`plans-b` → `plans`).
 */
export function parsePickRequest(winner: string, raw: unknown): ExplorePickInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BadRequest("Body must be a JSON object");
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.losers) || o.losers.length > MAX_EXPLORE_FILES || !o.losers.every(isDraftName))
    throw new BadRequest("losers must be a list of the other explore drafts");
  const out: ExplorePickInput = { name: winner.replace(/-[a-z]$/, ""), winner, losers: o.losers as string[] };
  if (o.name !== undefined) {
    if (!isDraftName(o.name)) throw new BadRequest("name must be lower-case letters, digits and hyphens");
    out.name = o.name;
  }
  if (o.why !== undefined) out.why = text(o.why, "why", 500);
  if (o.by !== undefined) out.by = text(o.by, "by", 200);
  if (o.criteria !== undefined) {
    if (!Array.isArray(o.criteria) || o.criteria.length > 10) throw new BadRequest("criteria must be a list of at most 10");
    out.criteria = o.criteria.map((c, i) => text(c, `criterion ${i + 1}`, 120));
  }
  if (o.reasons !== undefined) {
    if (!o.reasons || typeof o.reasons !== "object" || Array.isArray(o.reasons)) throw new BadRequest("reasons must be an object of draft to reasons");
    const reasons: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(o.reasons as Record<string, unknown>)) {
      if (!Array.isArray(v) || v.length > 20) throw new BadRequest("each draft's reasons must be a list of at most 20");
      reasons[k] = v.map((r, i) => text(r, `reason ${i + 1}`, 300));
    }
    out.reasons = reasons;
  }
  return out;
}

/** The body of `POST /api/explore-drafts/<id>/pick-instead { why?, reasons? }`, checked (DX-9); an empty body is fine. */
export function parsePickInsteadRequest(raw: unknown): { why?: string; reasons?: string[] } {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new BadRequest("Body must be a JSON object");
  const o = raw as Record<string, unknown>;
  const out: { why?: string; reasons?: string[] } = {};
  if (o.why !== undefined) out.why = text(o.why, "why", 500);
  if (o.reasons !== undefined) {
    if (!Array.isArray(o.reasons) || o.reasons.length > 20) throw new BadRequest("reasons must be a list of at most 20");
    out.reasons = o.reasons.map((r, i) => text(r, `reason ${i + 1}`, 300));
  }
  return out;
}

/**
 * The pick step's summary (its Why, in one line): the criteria, why the winner won, each loser's reasons and every
 * option's on-system score. `Criteria: calm · B: fewer colours · A: too busy · Scores: A 80% on-system · 1 off-token; B 100% on-system · 0 off-tokens`.
 */
export function pickStepSummary(t: ExplorePickTrail): string {
  const parts: string[] = [];
  if (t.criteria.length) parts.push(`Criteria: ${t.criteria.join(", ")}`);
  parts.push(`${t.option}: ${t.why ?? "picked"}`);
  for (const l of t.losers) parts.push(`${l.option}: ${l.reasons.length ? l.reasons.join("; ") : "set aside"}`);
  const scores = [...t.metrics].sort((a, b) => a.option.localeCompare(b.option)).map((m) => `${m.option} ${pickMetricNote(m)}`);
  if (scores.length) parts.push(`Scores: ${scores.join("; ")}`);
  return parts.join(" · ");
}

async function body(req: IncomingMessage): Promise<unknown> {
  const raw = await readBody(req);
  if (!raw.trim()) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw new BadRequest("Body must be JSON");
  }
}

/** The app's isolated component page (the Vite plugin's harness, #211), which renders a take from its copy. */
const COMPONENT_HARNESS = "/__inspa/component";

/**
 * The name of a module's `export default function Name`, which the component page renders by; or of the component a
 * take seeded from a screen with only named exports re-exports as its default (`export { InvoicesPage as default }`).
 */
export function defaultExportName(source: string): string | undefined {
  return /export\s+default\s+function\s+([A-Za-z_$][\w$]*)/.exec(source)?.[1] ?? /export\s*\{\s*([A-Za-z_$][\w$]*)\s+as\s+default\s*\}/.exec(source)?.[1];
}

/**
 * The reply of `GET /api/explore-drafts/<id>/render` (FR-19, FR-18): the draft's record with its fidelity (lo-fi by
 * default, so the kit's wireframe layer can draw it), its takes, and the git-ignored folder its files were copied
 * to (`.inspa/explore/<session>--<id>--<version>/`); `pages` is the app page each take renders at (the component page,
 * from that copy). `changed` is true when the draft
 * moved on since the last render. `check` is the check pass on it (RN-11): off-token values are proposals in a draft,
 * never errors, so the reply is 200 whatever it found.
 */
export function renderReply(root: string, copy: ExploreCopy, check: ExploreCheck) {
  return {
    ok: true as const,
    draft: copy.record,
    fidelity: copy.record.fidelity,
    takes: [...copy.takes, ...htmlTakesOf(copy)].sort(),
    pages: takePages(root, copy),
    files: copy.files,
    folder: copy.dir,
    changed: copy.refreshed,
    check: { offToken: check.offToken, proposals: check.proposals },
  };
}

/** The letters of a rendered copy's HTML takes (`A.html`…), DX-14 (#1601). */
function htmlTakesOf(copy: ExploreCopy): string[] {
  return copy.files.flatMap((f) => HTML_TAKE_FILE.exec(f)?.[1] ?? []);
}

/** The app page each take of a rendered copy renders at (the component page, from that copy), by take letter. */
export function takePages(root: string, copy: ExploreCopy): Record<string, string> {
  const pages: Record<string, string> = {};
  const state = copy.record.parent?.state;
  for (const take of copy.takes) {
    const file = `${copy.dir}/${take}.tsx`;
    const source = readFileSync(path.join(root, file), "utf8");
    const name = defaultExportName(source);
    if (!name) continue;
    // DX-11 (#1539): a take of a screen pinned to a state renders in that state: the page prop its branch tests
    // (`state === "empty"` → `props={"state":"empty"}`) and the frame state its data comes from (the proxy's fixtures).
    const subject = state ? stateBranchOf(source, state)?.subject : undefined;
    const query: Record<string, string> = { name, file, single: "1" };
    if (subject && state) query.props = JSON.stringify({ [subject]: state });
    if (state) query[FRAME_STATE_PARAM] = state;
    pages[take] = `${COMPONENT_HARNESS}?${new URLSearchParams(query)}`;
  }
  // DX-14 (#1601): an HTML take renders as the page it was asked from (a section's take on a page that includes it),
  // served by the project's static server with the take in place, from the copy.
  const htmlTakes = htmlTakesOf(copy);
  const parent = copy.record.parent;
  const target = htmlTakes.length && parent?.file ? htmlTakeTarget(root, parent.file) : undefined;
  for (const take of target ? htmlTakes : []) {
    const page = htmlTakePageUrl(copy.dir, take, target!, parent?.route);
    if (page) pages[take] = page;
  }
  return pages;
}

/** How long Make it real waits for its takes' thumbnails (DX-15) before it goes on without them. */
export const PICK_SHOTS_TIMEOUT_MS = 30_000;

/**
 * The PR says why (DX-15, #1602): when explore draft `id` is a pick's winner, shoot every take of that pick (the
 * winner and each option not picked) on its component page at desktop width and keep each picture on the explore ref
 * at `<id>/shots/<letter>.png`, for the hand-off's "Explored" section. Run right before Make it real, while every take
 * is still on the ref. A take that can't be shot is left without a picture; never throws. Returns `<id>/<letter>` of
 * each take shot.
 */
export async function shootPickTakes(root: string, sessionId: string, id: string, appUrl: string, screenshot: Screenshotter): Promise<string[]> {
  const trail = await pickTrailOfWinner(root, sessionId, id).catch(() => undefined);
  if (!trail) return [];
  const base = appUrl.replace(/\/+$/, "");
  const shot: string[] = [];
  const tmp = await mkdtemp(path.join(tmpdir(), "inspa-take-shots-"));
  try {
    for (const o of [{ id: trail.winner, option: trail.option }, ...trail.losers]) {
      try {
        if (!isDraftName(o.id) || !/^[A-Z]$/.test(o.option)) continue;
        const copy = await materializeExploreDraft(root, sessionId, o.id);
        if (!copy) continue;
        const pages = takePages(root, copy);
        const page = pages[o.option] ?? (copy.takes[0] ? pages[copy.takes[0]] : undefined);
        if (!page) continue;
        const file = path.join(tmp, `${o.id}-${o.option}.png`);
        const out = await screenshot([{ url: `${base}${page}`, pageFile: file, viewport: { ...DRAFT_SHOT_VIEWPORT } }]);
        if (!out.some((f) => path.resolve(f) === file)) continue;
        if (await writeExploreTakeShot(root, sessionId, o.id, o.option, await readFile(file))) shot.push(`${o.id}/${o.option}`);
      } catch {
        // This take goes to the hand-off without a picture; the section says so in words.
      }
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
  return shot;
}

/** The path segment of the undo for a set (`POST /api/explore-drafts/_restore`): no draft's id starts with `_`. */
export const EXPLORE_RESTORE_SEGMENT = "_restore";

/** The body of `POST /api/explore-drafts/_restore { ids }`, checked: the explore drafts to bring back. */
export function parseRestoreRequest(raw: unknown): string[] {
  const ids = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>).ids : undefined;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_EXPLORE_FILES || !ids.every(isDraftName))
    throw new BadRequest("ids must be a list of the explore drafts to bring back");
  return ids as string[];
}

/**
 * Stands in for the winner's id when the router's check runs {@link parsePickRequest} on a body: the winner only names
 * the pick when the body gives no `name`, which no refusal depends on.
 */
const PICK_CHECK_WINNER = "pick";

/** A body one of this route's readers refuses, as the route answers it: 400 `{ ok: false, error, reason }`. */
function readerRefusal(read: (body: unknown) => unknown) {
  return (body: unknown): { status: 400; body: { ok: false; error: string; reason: string } } | undefined => {
    try {
      read(body);
      return undefined;
    } catch (e) {
      if (!(e instanceof BadRequest)) return undefined;
      return { status: 400, body: { ok: false, error: e.message, reason: "invalid-request" } };
    }
  };
}

/**
 * The explore writes the router checks (command-check.ts `ROUTE_REFUSALS`), refused in this route's own words (#12):
 * a pick (`canvas.pickExploreDraft`) and bringing several back (`canvas.restoreExploreDrafts`). The check runs the
 * route's own reader, so a body the schema refuses gets the same 400 sentence it always got; every sentence is fixed,
 * so a pick's `reasons`, keyed by the drafts sent, never has a key quoted back (#1572). A body the schema refuses but
 * the reader takes is handed on to the route.
 */
export const EXPLORE_REFUSALS: ReadonlyMap<string, (body: unknown) => { status: 400; body: unknown } | undefined> = new Map([
  [pickExploreDraftCommand.name, readerRefusal((b) => parsePickRequest(PICK_CHECK_WINNER, b))],
  [restoreExploreDraftsCommand.name, readerRefusal(parseRestoreRequest)],
]);

const NO_SESSION = new ExploreDraftError("no-history", "Explore drafts need a design open on this project");

export function createExploreDraftsApi(opts: EditApiOptions) {
  async function session(): Promise<Session> {
    if (!opts.session) throw NO_SESSION;
    let s: Session;
    try {
      s = await opts.session.ensure();
    } catch {
      throw NO_SESSION;
    }
    // An undone Make it real puts its explore draft back on the ref; a redone one clears it again (FR-19).
    await reconcileMadeReal(s).catch(() => undefined);
    // DX-9: an undone Brought back or Picked instead step puts the pick back as it was; a redo puts the change back.
    await reconcileExploreSteps(s).catch(() => undefined);
    return s;
  }

  async function handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const rest = path.slice(EXPLORE_DRAFTS_PATH.length).replace(/^\//, "");
    const [id, action, ...extra] = rest ? rest.split("/") : [];
    const method = req.method ?? "GET";
    const query = new URLSearchParams((req.url ?? "").split("?")[1] ?? "");
    // DX-12: `?session=<id>` names the earlier session whose ref keeps the explore draft; none is the current one.
    const earlier = query.get("session");
    if (earlier !== null) exploreRef(earlier);
    const from = async (): Promise<string> => earlier ?? (await session()).id;

    // DX-6: Undo a throw-away of several, in one change to the ref.
    if (id === EXPLORE_RESTORE_SEGMENT && action === undefined) {
      if (method !== "POST") return sendJson(res, 405, { ok: false, error: "Use POST", reason: "invalid-request" });
      const ids = parseRestoreRequest(await body(req));
      const drafts = await restoreExploreDrafts(opts.root, await from(), ids);
      if (!drafts.length) return sendJson(res, 404, { ok: false, error: "There is nothing thrown away to bring back", reason: "not-found" });
      return sendJson(res, 200, { ok: true, drafts });
    }
    if (
      extra.length ||
      (action !== undefined &&
        action !== "restore" &&
        action !== "make-real" &&
        action !== "pick" &&
        action !== "bring-back" &&
        action !== "pick-instead" &&
        action !== "render" &&
        action !== "files" &&
        action !== "prompt")
    )
      return sendJson(res, 404, { ok: false, error: "There is no such explore draft action", reason: "not-found" });

    if (id === undefined) {
      if (method === "GET") {
        const sid = (await session()).id;
        if (query.get("sessions") === "all") return sendJson(res, 200, { session: sid, drafts: await listAllExploreDrafts(opts.root) });
        return sendJson(res, 200, { drafts: await listExploreDrafts(opts.root, sid) });
      }
      if (method === "DELETE") {
        // DX-6: throw a whole set away, in one change to the ref.
        const set = query.get("set") ?? "";
        if (!isDraftName(set)) throw new BadRequest("Say which set to throw away: ?set=<name>");
        const sid = await from();
        const ids = await deleteExploreDrafts(opts.root, sid, exploreSetIds(await listExploreDrafts(opts.root, sid), set));
        if (!ids.length) return sendJson(res, 404, { ok: false, error: `There is no explore set "${set}" to throw away`, reason: "not-found" });
        return sendJson(res, 200, { ok: true, set, ids });
      }
      if (method !== "POST") return sendJson(res, 405, { ok: false, error: "Use GET, POST or DELETE", reason: "invalid-request" });
      const raw = await body(req);
      if (raw && typeof raw === "object" && !Array.isArray(raw) && "prompt" in raw) {
        const ask = parseExplorePromptRequest(raw);
        // SR-8: beside a screen, the draft remembers the page that draws it, so Make it real can replace that page.
        if (ask.parent) ask.parent = withOriginPage(opts.root, ask.parent);
        const agent = typeof opts.agent === "function" ? opts.agent() : (opts.agent ?? getAgentFor(opts.root, "edit"));
        const explore = await exploreFromPrompt(opts.root, (await session()).id, ask, agent);
        return sendJson(res, 200, { ok: true, explore });
      }
      const input = parseExploreDraftRequest(raw);
      const draft = await createExploreDraft(opts.root, (await session()).id, input);
      return sendJson(res, 200, { ok: true, draft });
    }
    if (!isDraftName(id)) return sendJson(res, 404, { ok: false, error: "There is no explore draft by that name", reason: "not-found" });

    if (action === undefined) {
      if (method === "GET") {
        const found = await readExploreDraft(opts.root, await from(), id);
        if (!found) return sendJson(res, 404, { ok: false, error: `There is no explore draft "${id}"`, reason: "not-found" });
        return sendJson(res, 200, { draft: found.record, files: Object.fromEntries([...found.files].map(([f, b]) => [f, b.toString("utf8")])) });
      }
      if (method !== "DELETE") return sendJson(res, 405, { ok: false, error: "Use GET or DELETE", reason: "invalid-request" });
      if (!(await deleteExploreDraft(opts.root, await from(), id)))
        return sendJson(res, 404, { ok: false, error: `There is no explore draft "${id}" to throw away`, reason: "not-found" });
      return sendJson(res, 200, { ok: true, id, ids: [id] });
    }

    if (action === "render") {
      if (method !== "GET") return sendJson(res, 405, { ok: false, error: "Use GET", reason: "invalid-request" });
      const sid = await from();
      const copy = await materializeExploreDraft(opts.root, sid, id);
      const check = copy && (await checkExploreDraft(opts.root, sid, id));
      if (!copy || !check) return sendJson(res, 404, { ok: false, error: `There is no explore draft "${id}"`, reason: "not-found" });
      return sendJson(res, 200, renderReply(opts.root, copy, check));
    }
    if (method !== "POST") return sendJson(res, 405, { ok: false, error: "Use POST", reason: "invalid-request" });
    if (action === "files") {
      const raw = await body(req);
      const { files } = parseExploreDraftRequest({ intent: { asked: id }, ...(raw && typeof raw === "object" ? raw : {}) });
      const draft = await writeExploreDraftFiles(opts.root, await from(), id, files);
      if (!draft) return sendJson(res, 404, { ok: false, error: `There is no explore draft "${id}"`, reason: "not-found" });
      return sendJson(res, 200, { ok: true, draft });
    }
    if (action === "prompt") {
      if (earlier !== null && earlier !== (await session()).id)
        throw new BadRequest("Bring this exploration back onto the canvas before you ask for more from it");
      const raw = await body(req);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BadRequest("Body must be a JSON object");
      const ask = { ...parseExplorePromptRequest(raw as Record<string, unknown>), from: id };
      const agent = typeof opts.agent === "function" ? opts.agent() : (opts.agent ?? getAgentFor(opts.root, "edit"));
      const explore = await exploreFromPrompt(opts.root, (await session()).id, ask, agent);
      return sendJson(res, 200, { ok: true, explore });
    }
    if (action === "restore") {
      const draft = await restoreExploreDraft(opts.root, await from(), id);
      if (!draft) return sendJson(res, 404, { ok: false, error: `There is no thrown-away explore draft "${id}" to bring back`, reason: "not-found" });
      return sendJson(res, 200, { ok: true, draft });
    }
    if (action === "pick-instead" && earlier === null && (await isVariantPickOption(await session(), id))) {
      // DX-9 (#1597): an option of a composer ×3 pick ("Continue with this option"): the winner's code is in the files,
      // so picking this one instead swaps the code as ONE History step (hand edits go in first, as their own step) and
      // the explore ref follows it. One ⌘Z puts the old pick's code and the decision back.
      const input = parsePickInsteadRequest(await body(req));
      const s = await session();
      const hand = (await handEditedFiles(s).catch(() => [])).length > 0;
      const plan = await planVariantPickInstead(s, id, { ...input, step: nextStep(s) + (hand ? 1 : 0) });
      const step = await applyStep(s, plan.patch, {
        kind: "pick",
        prompt: `Picked ${plan.option} instead of ${plan.instead} · ${plan.name}`,
        summary: `${plan.option}'s code in place of ${plan.instead}'s; ${plan.instead} kept as a rejected take`,
        component: plan.name,
      });
      await applyVariantInstead(opts.root, s.id, step.at, plan.files);
      return sendJson(res, 200, { ok: true, name: plan.name, option: plan.option, instead: plan.instead, step: s.cur });
    }
    if (action === "pick") {
      const input = parsePickRequest(id, await body(req));
      const s = await session();
      // PF-Explore › "It remembers": the pick is a History step, "Picked B · plans". The step is a checkpoint on the
      // session's own ref: the working tree, the index and every branch stay as they are. Hand edits go in first.
      if ((await handEditedFiles(s).catch(() => [])).length) await checkpoint(s, { kind: "manual", summary: "Edits made outside Inspa" });
      const picked = await pickExploreDraft(opts.root, earlier ?? s.id, { ...input, step: { n: nextStep(s), session: s.id } });
      const option = picked.trail.option;
      await checkpoint(s, {
        kind: "pick",
        prompt: `Picked ${option} · ${input.name}`,
        summary: pickStepSummary(picked.trail),
        component: input.name,
      });
      const { draft, status, asked, takes, criteria } = picked.intent;
      return sendJson(res, 200, {
        ok: true,
        winner: picked.winner,
        rejected: picked.rejected,
        intent: { draft, status, asked, takes, ...(criteria ? { criteria } : {}) },
        trail: picked.trail,
        step: s.cur,
      });
    }
    if (action === "bring-back" || action === "pick-instead") {
      const raw = await body(req);
      const s = await session();
      const input = action === "pick-instead" ? parsePickInsteadRequest(raw) : {};
      // One History step each (DX-9), on the session's own ref: the working tree and every branch stay as they are.
      // Hand edits go in first, as their own step; the pick's Why (History) follows the step that made it.
      const hand = (await handEditedFiles(s).catch(() => [])).length > 0;
      const plan =
        action === "bring-back"
          ? await planBringBack(opts.root, s.id, id)
          : await planPickInstead(opts.root, s.id, id, { ...input, step: { n: nextStep(s) + (hand ? 1 : 0), session: s.id } });
      if (hand) await checkpoint(s, { kind: "manual", summary: "Edits made outside Inspa" });
      const step = await checkpoint(s, {
        kind: "pick",
        prompt: action === "bring-back" ? `Brought back ${plan.option} · ${plan.name}` : `Picked ${plan.option} instead of ${plan.instead} · ${plan.name}`,
        summary:
          action === "bring-back"
            ? `${plan.option} is a candidate again; its reasons stay in the decision`
            : `${plan.option} picked instead of ${plan.instead}; ${plan.instead} kept as a rejected take`,
        component: plan.name,
      });
      await applyExploreStep(opts.root, s.id, step.at, plan.files);
      return sendJson(res, 200, { ok: true, name: plan.name, option: plan.option, ...(plan.instead ? { instead: plan.instead } : {}), step: s.cur });
    }
    const target = parseMakeRealRequest(await body(req));
    const s = await session();
    // DX-15: a pick's winner takes a picture of every take of the pick first, while they are all still on the ref, so
    // the hand-off's PR can show them. Only with a screenshot browser ready; bounded, and never fails Make it real.
    if (opts.shots?.url) {
      const status = (opts.shots.browserStatus ?? (() => sharedScreenshotBrowser().getStatus()))();
      if (opts.shots.screenshot || status.state === "ready") {
        const shooting = shootPickTakes(opts.root, earlier ?? s.id, id, opts.shots.url, opts.shots.screenshot ?? playwrightScreenshotter).catch(() => []);
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([shooting, new Promise((r) => (timer = setTimeout(r, PICK_SHOTS_TIMEOUT_MS)))]);
        clearTimeout(timer);
      }
    }
    const made = await makeExploreDraftReal(s, id, target, { from: earlier ?? s.id });
    return sendJson(res, 200, {
      ok: true,
      made: {
        id: made.id,
        to: made.to,
        ...(made.name ? { name: made.name } : {}),
        ...(made.page ? { page: made.page } : {}),
        files: made.files,
        step: s.checkpoints.findIndex((c) => c.sha === made.step.sha),
        cleared: made.cleared,
        // DX-10 (#1538): off-token values snapped onto a token, and those left (each listed in the plan).
        offToken: made.offToken,
      },
    });
  }

  return function route(req: IncomingMessage, res: ServerResponse, path: string): boolean {
    if (path !== EXPLORE_DRAFTS_PATH && !path.startsWith(`${EXPLORE_DRAFTS_PATH}/`)) return false;
    handle(req, res, path).catch((e: unknown) => {
      if (res.headersSent) return;
      const { status, body: reply } = exploreFailure(e);
      sendJson(res, status, reply);
    });
    return true;
  };
}
