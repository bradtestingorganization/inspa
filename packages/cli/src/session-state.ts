/**
 * The server's current design session (#204), shared by the edit API and the variants
 * API so that prompt edits and continued options (#208) become steps of one session.
 *
 * The session starts lazily, right before the first agent action of this server run, so
 * checkpoint 0 is the tree as the designer left it. After a restart (#205), the newest
 * saved session whose base commit is still HEAD is picked up again, so the History
 * panel and undo survive restarting `inspa`.
 *
 *   GET /api/session → { session: null } | { session: { id, name, cur, steps: [{ n, kind, prompt?, summary?, src?, component?, route?, model?, elapsedMs?, timing?, files?, at }] } }
 *   (`route`: the app route the step was made on, #264; `timing`: where the edit's time went, #1372:
 *   `{ queuedAt, mode: direct|scoped|open, model?, agentStartedMs?, firstToolMs?, firstWriteMs?, agentFinishedMs?, doneMs?, reloadMs?, widened?, warm? }`,
 *   every `…Ms` counted from `queuedAt`)
 *
 * History controls (#205), all POST with a JSON body, answering
 * `{ ok: true, session, files? }` (files: what changed on disk) or
 * `{ ok: false, reason, error, files? }`:
 *
 *   POST /api/session/undo            → back one step              (409 nothing-to-undo at step 0)
 *   POST /api/session/redo            → forward one step           (409 nothing-to-redo)
 *   POST /api/session/goto   { n }    → jump to step n (0 = the start); also answers `from`, the step to go to to be back
 *       A step made after an undo or a jump back is added after every step there is: what was undone is never cut off.
 *       Files saved outside Inspa in the way of undo, redo or goto are recorded as a step first.
 *   POST /api/session/drop   { n }    → remove step n; later steps are rebuilt without it
 *   POST /api/session/revert { n } | { steps: n[] } → undo those steps (1..cur) without losing the later ones:
 *       their changes are reverse-applied to the current files as ONE new `revert` step ("Undid change n: …"),
 *       so Undo of that step brings them back. 409 `conflict` (with `files`) when a later step changed the
 *       same lines (nothing changes); 409 `nothing-to-undo` when the changes are already gone.
 *   POST /api/session/new    { name? }→ start a new session from the files as they are now
 *   POST /api/session/rename { name, id? } → rename the current session, or (#1378) the one with `id`
 *   POST /api/session/fork   { n?, name?, id? } → fork the current session (or, #1378, the one
 *       with `id`) at step n (default: its current step) into a new session and switch the canvas to it (#493)
 *   POST /api/session/switch { id }  → switch the canvas to another session of this repo (#493):
 *       the files move to that session's current step; neither session's steps change
 *   POST /api/session/checkpoint { summary, prompt?, src?, route? } → record the files as they are
 *       now (edits an outside agent made, e.g. through the MCP `record_step` tool, #990) as one
 *       named `manual` step; starts the session lazily. 409 `no-changes` when the files equal the
 *       current step (a session started by this very call has nothing to record yet).
 *
 *   GET /api/session/list → { sessions: [{ id, name, steps, cur, updatedAt, current, forkedFrom? }] }
 *       the repo's sessions that start from HEAD (plus the current one), oldest first (#493)
 *
 * Sessions view (#1378): every session of the repo with its status, which is read (from the
 * handoff the session recorded and the PR's state through `gh`), never typed.
 *
 *   GET /api/session/overview → { sessions: [{ id, name, current, openable, changes, steps, updatedAt,
 *       screens: route[], starred: [{ n, title, reason }], status, label, branch?, pr?: { number, url?, title?, draft?, checks? },
 *       changedSinceHandoff, changesSinceHandoff, check?: { findings, contrast } | { error }, forkedFrom? }] }
 *       `status`: draft | in-review | approved | shipped | closed | handed-off (the PR can't be read).
 *       The session on the canvas first, then the most recently changed.
 *   POST /api/session/discard { id } → remove that session's local data (its checkpoints, notes and
 *       screenshots). Discarding the session on the canvas first moves the files off it: to the most
 *       recently used other session, else back to how they were when the session started. Branches
 *       and pull requests are never touched. Answers `{ ok, discarded, session, files }`.
 *   POST /api/session/star { n, reason } → star step n of the current session with a one-line
 *       reason; `reason: null` removes the star. Steps carry `star` in `GET /api/session`.
 *
 * 409 `busy` while an edit or another history action runs; 409 `conflict` (with `files`)
 * when a move would overwrite hand edits or a drop clashes with a later step, and then
 * nothing changes; 400 `invalid-request` for a bad body or step number. After every move
 * the chain-editing history (#207) is rebuilt from the steps up to the current one.
 *
 * Visual compare (#214): the edit API screenshots the app before and after each step.
 *
 *   GET /api/session/shots → { session: null | id, cur, steps: [{ n, before?, after?, conditions?, pending? }], compare: { before?, after?, fromStep?, toStep? }, fix }
 *       where each side is { page?: url, element?: url, skipped?: why } and the urls are
 *       `/api/session/shots/<id>/<file>.png`. Waits for screenshots still being taken.
 *       `?wait=0` (#1369) answers at once instead: a step whose after shot is still being taken has
 *       `pending: true` and what it has so far (its before side). `conditions` is what the step was
 *       shot in ({ width, height, theme?, route? }). Only steps up to the current one are listed (an
 *       undone change shows no shots; Redo brings them back), and Drop deletes the dropped step's
 *       shots and those of the steps rebuilt after it. `fix` says how to get a screenshot browser.
 *   GET /api/session/shots/<id>/<n>-<before|after>-<page|element>.png → image/png
 *
 * Diff viewer (#241), read-only (no file on disk changes):
 *
 *   GET /api/session/diff?step=N         → { diffs: FileDiff[] } what step N (1..last) changed
 *   GET /api/session/diff?exclude=1,3    → { diffs } session start → current step, without the
 *       listed steps (what a session handoff with those steps unticked would contain);
 *       409 `conflict` (with `files`) when a later step builds on an excluded one.
 *   No session yet → { diffs: [] }. 400 `invalid-request` for a bad step number.
 *
 * Designer notes (#290), pinned to elements, kept with the session under `.inspa/`:
 *
 *   GET  /api/session/notes                                   → { notes: DesignerNote[] }
 *   POST /api/session/notes        { src, text, component?, route?, author?, mentions? } → { ok, note, notes }
 *   POST /api/session/notes/update { id, text?, src?, resolved?, sent? } → { ok, note, notes }
 *   POST /api/session/notes/reply  { id, text, author?, mentions? } → { ok, note, notes }  (E13 PP-6: a thread under the pin)
 *   POST /api/session/notes/delete { id }                     → { ok, notes }
 *   POST /api/session/notes/sync   { present: src[], route? } → { ok, notes }  (detached state)
 *
 * 400 `invalid-request` for a bad body, 404 `no-note` for an unknown id.
 */
import { execFile } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import * as core from "@inspa/core";
import type { EditHistory, Session, SideShots } from "@inspa/core";
import { type DaemonEvent, type SessionHistory } from "@inspa/protocol";
import type { EventBus } from "./event-bus.js";
import { githubPrReader } from "./github-runner.js";
import { BodyTooLargeError, readBody, sendJson } from "./http.js";

export interface SessionState {
  /** The session, if one has started (or was picked up after a restart). */
  current(): Session | undefined;
  /** The session, starting it now if needed. */
  ensure(): Promise<Session>;
  /** Resolves once the previous run's session (if any) has been looked for. */
  ready(): Promise<void>;
  /** Handles `GET /api/session`, `POST /api/session/<action>` and `/api/session/shots…`; returns false for other paths. */
  handle(req: IncomingMessage, res: ServerResponse): boolean;
  /**
   * Remember screenshots being taken in the background, so `GET /api/session/shots` waits for them.
   * `step` (#1369): the step they belong to, listed as `pending` by `GET /api/session/shots?wait=0`.
   */
  track(p: Promise<unknown>, step?: number): void;
  /** True while a history action (undo, goto, drop, …) is moving files. */
  isBusy(): boolean;
  /** Tell history actions to wait for something else too (the edit API's own setup). */
  alsoBusyWhen(check: () => boolean): void;
  /** Run a history action (`undo`, `redo`, `goto`, `drop`, `new`, `rename`); used by `POST /api/undo` too. */
  act(action: string, body?: Record<string, unknown>): Promise<ActionResult>;
}

export interface SessionStateOptions {
  /** Name of a session started lazily. Default "Design session". */
  name?: string;
  /** Pick up the newest saved session whose base is still HEAD (default true). */
  resume?: boolean;
  /** Chain-editing history (#207) to rebuild from the session's steps after every move. */
  history?: EditHistory;
  /**
   * Sessions view (#1378): reads a handoff PR's state. Default: `githubPrReader()`;
   * `null` never asks, so handed-off sessions read "Handed off". Tests pass a mocked reader.
   */
  prReader?: core.PrReader | null;
  /** Branch the sessions' design check compares with (#1378). Default: the checked-out branch, else `main`. */
  baseRef?: string;
  /** The event socket's bus (#12): every History action that moves the files publishes `step.moved` on it. */
  events?: EventBus;
}

/** The History actions that leave the files at another step, or in another session (#12, `step.moved`). */
const MOVES = new Set(["undo", "redo", "goto", "drop", "fork", "switch", "new", "discard", "update", "copy"]);
/** `step.moved.files` is at most this long; a client that needs more reads `GET /api/session`. */
const MAX_EVENT_FILES = 1000;

/** The canvas's session and step, to tell whether an action moved them. */
export interface SessionPlace {
  id: string;
  cur: number;
}

/**
 * The `step.moved` event (#12) for a History action's answer, or undefined when the action moved nothing: it
 * failed, it adds a step instead (`checkpoint`, `revert`: core reports those, session-events.ts publishes
 * `step.added`), it is not a move (`star`, `rename`), it left no session on the canvas, or the canvas is where it
 * was (`before`) with no file changed (discarding another session).
 */
export function stepMovedEvent(action: string, result: ActionResult, before?: SessionPlace): DaemonEvent | undefined {
  if (result.status !== 200 || !MOVES.has(action)) return undefined;
  const session = result.body.session as { id?: unknown; cur?: unknown } | null | undefined;
  if (!session || typeof session.id !== "string" || typeof session.cur !== "number") return undefined;
  const files = Array.isArray(result.body.files) ? (result.body.files as unknown[]).filter((f): f is string => typeof f === "string" && f.length > 0) : [];
  if (!files.length && before?.id === session.id && before.cur === session.cur) return undefined;
  return { type: "step.moved", sessionId: session.id, cur: session.cur, files: files.slice(0, MAX_EVENT_FILES) };
}

export interface ActionResult {
  status: number;
  body: Record<string, unknown>;
}

export const SESSION_ACTIONS = ["undo", "redo", "goto", "drop", "revert", "new", "rename", "fork", "switch", "checkpoint", "discard", "star"] as const;
/** Longest summary / prompt kept on a recorded step (#990). */
const MAX_SUMMARY = 200;
const MAX_PROMPT = 4000;
const ACTION_PREFIX = "/api/session/";
const MAX_BODY = 64 * 1024;
/** Steps (newest) whose diffs are given back to the agent after a move; older ones keep prompt + files. */
const HISTORY_DIFF_STEPS = 5;

const SHOT_PREFIX = "/api/session/shots/";
const NOTES_PATH = "/api/session/notes";
const DIFF_PATH = "/api/session/diff";
const LIST_PATH = "/api/session/list";
const OVERVIEW_PATH = "/api/session/overview";
const HISTORY_PATH = "/api/session/history";

/**
 * History as a conversation (#879, C11): `GET /api/session/history` → `{ session, cur, days: [{ day, entries }],
 * counts }`, core `sessionHistory` over the session's steps, skipped runs and element shots. An entry made in a
 * draft (`inspa/drafts/…`) carries no file names. Revert one change with `POST /api/session/revert { n: step }`, a
 * whole turn with `{ steps }` (its changes still in the files), each one new step.
 */
export async function publicHistory(s: Session | undefined): Promise<SessionHistory> {
  if (!s) return core.sessionHistory(undefined);
  return core.sessionHistory(s, await historyOptions(s));
}

/** The files, shots and draft test `sessionHistory` reads for `s`. */
export async function historyOptions(s: Session): Promise<core.HistoryOptions> {
  const files = await stepFiles(s).catch(() => [] as Array<string[] | undefined>);
  const shots = new Map<number, { before?: string; after?: string }>();
  const url = (f: string) => `${SHOT_PREFIX}${s.id}/${encodeURIComponent(f)}`;
  for (const m of await core.readStepShots(s).catch(() => [])) {
    const before = m.before?.element;
    const after = m.after?.element;
    if (before || after) shots.set(m.n, { ...(before ? { before: url(before) } : {}), ...(after ? { after: url(after) } : {}) });
  }
  return { files, shots, isDraft: isDraftWork };
}

/** A step made in a draft (`inspa/drafts/<name>/…`, Decisions › Files, not modes): no file names in its entry. */
export function isDraftWork(src: string | undefined, files?: readonly string[]): boolean {
  const inDrafts = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").startsWith(`${core.DRAFTS_PATH}/`);
  if (src) return inDrafts(src);
  return !!files?.length && files.every((f) => inDrafts(f) || f === "inspa/README.md");
}

/** One row of the History panel's session switcher (#493). */
export function sessionSummary(s: Session, currentId?: string) {
  const last = s.checkpoints[s.checkpoints.length - 1];
  return {
    id: s.id,
    name: s.name,
    steps: s.checkpoints.length - 1,
    cur: s.cur,
    updatedAt: last?.at ?? s.createdAt,
    current: s.id === currentId,
    ...(s.forkedFrom ? { forkedFrom: { ...s.forkedFrom } } : {}),
  };
}

/** The design check of a session, as its card shows it (#1378): counts, or why it couldn't run. */
export type CardCheck = { findings: number; contrast: number } | { error: string };

/** Design checks by what was checked (base branch + the session's base and current checkpoint): commits never change. */
const checkCache = new Map<string, CardCheck>();

async function cardCheck(s: Session, baseRef: string): Promise<CardCheck | undefined> {
  if (s.cur < 1) return undefined;
  const key = `${s.root}\0${baseRef}\0${s.base}\0${s.checkpoints[s.cur]?.sha ?? ""}`;
  const hit = checkCache.get(key);
  if (hit) return hit;
  let out: CardCheck;
  try {
    const check = await core.sessionDesignCheck(s, { baseRef });
    out = "error" in check ? { error: check.error } : { findings: check.findings.length, contrast: check.contrast?.length ?? 0 };
  } catch (e) {
    out = { error: e instanceof Error ? e.message : String(e) };
  }
  if (!("error" in out)) {
    if (checkCache.size > 500) checkCache.clear();
    checkCache.set(key, out);
  }
  return out;
}

/** One line naming a step, for a starred change on a card. */
function stepLine(c: core.Checkpoint): string {
  const text = (c.prompt ?? c.summary ?? "").replace(/\s+/g, " ").trim();
  return (text || `${c.kind} edit`).slice(0, 160);
}

/** One card of the Sessions view (#1378). The status is derived here, from the handoff record and the PR. */
export async function sessionCard(
  s: Session,
  o: { currentId?: string | undefined; head?: string | undefined; prReader: core.PrReader | null; baseRef: string },
) {
  const [status, check] = await Promise.all([core.sessionStatus(s, o.prReader), cardCheck(s, o.baseRef)]);
  const starred = s.checkpoints.flatMap((c, n) => (core.liveSteps(s).includes(n) && c.star ? [{ n, title: stepLine(c), reason: c.star }] : []));
  return {
    ...sessionSummary(s, o.currentId),
    /** It can be put on the canvas: it starts from the commit that is checked out. */
    openable: s.id === o.currentId || s.base === o.head,
    changes: core.liveSteps(s).length,
    screens: core.sessionScreens(s),
    starred,
    ...status,
    ...(check ? { check } : {}),
  };
}

async function headOf(root: string): Promise<string | undefined> {
  return new Promise<string | undefined>((ok) =>
    execFile("git", ["rev-parse", "--verify", "HEAD^{commit}"], { cwd: root }, (err, out) => ok(err ? undefined : out.trim())),
  );
}

/** The sessions a designer can switch between: those starting from HEAD, plus the current one. */
async function switchable(root: string, current: Session | undefined): Promise<Session[]> {
  const head = await headOf(root);
  const list = await core.listSessions(root).catch(() => [] as Session[]);
  return list.filter((x) => x.base === head || x.id === current?.id);
}

/** The `GET /api/session/diff` answer (#241); throws ActionError for a bad query or a conflict. */
export async function sessionDiff(s: Session | undefined, query: URLSearchParams): Promise<core.FileDiff[]> {
  if (!s) return [];
  const last = s.checkpoints.length - 1;
  const bad = (msg: string) => new ActionError(400, "invalid-request", msg);
  const step = query.get("step");
  if (step !== null) {
    const n = Number(step);
    if (!/^\d+$/.test(step) || n < 1 || n > last) throw bad(`Pick a step number (this session's steps: ${last >= 1 ? `1..${last}` : "none"}).`);
    return core.stepDiff(s, n);
  }
  const raw = query.get("exclude") ?? "";
  const exclude = raw
    .split(",")
    .filter((x) => x.trim() !== "")
    .map((x) => x.trim());
  if (exclude.some((x) => !/^\d+$/.test(x) || Number(x) < 1 || Number(x) > s.cur)) throw bad(`exclude lists steps 1..${s.cur} (comma-separated).`);
  if (s.cur === 0) return [];
  try {
    const copy = exclude.length ? await core.withoutSteps(s, exclude.map(Number)) : s;
    return core.diff(copy, 0, copy.cur);
  } catch (e) {
    if (e instanceof core.SessionConflictError) throw new ActionError(409, "conflict", e.message, e.files);
    throw e;
  }
}

function sideUrls(id: string, side: SideShots | undefined) {
  if (!side) return undefined;
  const url = (f: string) => `${SHOT_PREFIX}${id}/${encodeURIComponent(f)}`;
  return {
    ...(side.page ? { page: url(side.page) } : {}),
    ...(side.element ? { element: url(side.element) } : {}),
    ...(side.skipped ? { skipped: side.skipped } : {}),
  };
}

/**
 * The `GET /api/session/shots` answer for a session. `pending` (#1369): steps whose after shot is
 * still being taken. Steps after the current one (undone) are left out.
 */
export async function publicShots(s: Session | undefined, pending?: ReadonlySet<number>) {
  const fix = core.SCREENSHOT_BROWSER_FIX;
  if (!s) return { session: null, cur: 0, steps: [], compare: {}, fix };
  const list = (await core.readStepShots(s, pending)).filter((m) => m.n <= s.cur);
  // A step whose first shot is still being taken has no manifest yet: list it anyway, as pending.
  for (const n of pending ?? []) {
    if (n >= 1 && n <= s.cur && !list.some((m) => m.n === n)) list.push({ n });
  }
  list.sort((a, b) => a.n - b.n);
  const steps = list.map((m) => ({
    n: m.n,
    ...(m.before ? { before: sideUrls(s.id, m.before) } : {}),
    ...(m.after ? { after: sideUrls(s.id, m.after) } : {}),
    ...(m.conditions ? { conditions: { ...m.conditions } } : {}),
    ...(pending?.has(m.n) && !m.after ? { pending: true } : {}),
  }));
  const c = core.sessionCompare(list, s.cur);
  const url = (f: string) => `${SHOT_PREFIX}${s.id}/${encodeURIComponent(f)}`;
  return {
    session: s.id,
    cur: s.cur,
    steps,
    compare: {
      ...(c.before ? { before: url(c.before), fromStep: c.fromStep } : {}),
      ...(c.after ? { after: url(c.after), toStep: c.toStep } : {}),
    },
    fix,
  };
}

/** A step's credit (#141) as the API sends it: `{ author }` when it names anyone, else nothing. */
function withAuthor(c: Session["checkpoints"][number]): { author?: { person?: string; agent?: string; model?: string } } {
  const author = core.stepAuthor(c);
  return author ? { author } : {};
}

/** The public shape of a session in API responses. `files[n]`: root-relative paths step n changed. */
export function publicSession(s: Session, files?: Array<string[] | undefined>) {
  return {
    id: s.id,
    name: s.name,
    cur: s.cur,
    steps: s.checkpoints.map((c, n) => ({
      n,
      kind: c.kind,
      ...(c.prompt ? { prompt: c.prompt } : {}),
      ...(c.summary ? { summary: c.summary } : {}),
      ...(c.src ? { src: c.src } : {}),
      ...(c.component ? { component: c.component } : {}),
      ...(c.also?.length ? { also: c.also.map((a) => ({ ...a })) } : {}),
      ...(c.count ? { count: c.count } : {}),
      ...(c.route ? { route: c.route } : {}),
      ...(c.star ? { star: c.star } : {}),
      ...(c.model ? { model: c.model } : {}),
      ...withAuthor(c),
      ...(c.vote ? { vote: { ...c.vote } } : {}),
      ...(typeof c.elapsedMs === "number" ? { elapsedMs: c.elapsedMs } : {}),
      ...(c.direct ? { direct: true } : {}),
      ...(c.behaviourChange?.reasons.length ? { behaviourChange: { reasons: [...c.behaviourChange.reasons] } } : {}),
      ...(c.timing ? { timing: { ...c.timing } } : {}),
      ...(c.check ? { check: c.check } : {}),
      ...(files?.[n] ? { files: files[n] } : {}),
      ...(c.runId ? { runId: c.runId } : {}),
      ...(c.reverts?.length ? { reverts: [...c.reverts] } : {}),
      ...(c.back === undefined ? {} : { back: c.back }),
      at: c.at,
    })),
  };
}

/** Per-step changed files, cached by commit pair (checkpoints are immutable commits). */
const filesCache = new Map<string, string[]>();
export async function stepFiles(s: Session): Promise<Array<string[] | undefined>> {
  const out: Array<string[] | undefined> = [undefined];
  for (let n = 1; n < s.checkpoints.length; n++) {
    const key = `${s.root}\0${s.checkpoints[n - 1]!.sha}\0${s.checkpoints[n]!.sha}`;
    let files = filesCache.get(key);
    if (!files) {
      try {
        files = await core.changedFiles(s, n - 1, n);
        if (filesCache.size > 2000) filesCache.clear();
        filesCache.set(key, files);
      } catch {
        files = undefined;
      }
    }
    out.push(files);
  }
  return out;
}

/** How many changes a pull request of `s` would hold. */
export async function changesOf(s: Session): Promise<number> {
  return (await core.designContents(s)).steps.length;
}

/** `publicSession` with each step's files filled in, and the steps that are still in the app. */
export async function publicSessionWithFiles(s: Session) {
  const [files, contents] = await Promise.all([stepFiles(s), core.designContents(s).catch(() => undefined)]);
  return { ...publicSession(s, files), ...(contents ? { changes: contents.steps } : {}) };
}

class ActionError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    message: string,
    readonly files?: string[],
  ) {
    super(message);
  }
}

function stepNumber(body: Record<string, unknown>, s: Session, min: number): number {
  const n = body.n;
  if (typeof n !== "number" || !Number.isInteger(n) || n < min || n >= s.checkpoints.length) {
    const range = s.checkpoints.length - 1 >= min ? `${min}..${s.checkpoints.length - 1}` : "none";
    throw new ActionError(400, "invalid-request", `Pick a step number n (this session's steps: ${range}).`);
  }
  return n;
}

function conflictMessage(e: core.SessionConflictError, what: string): string {
  if (e.message.startsWith("Can't drop") || e.message.startsWith("Can't undo change")) return e.message;
  const files = e.files.join(", ");
  return `Can't ${what}: ${files} ${e.files.length === 1 ? "was" : "were"} edited outside Inspa since this step, and moving would overwrite that work. Nothing was changed. Save those edits as a step (make another edit) or revert them, then try again.`;
}

/**
 * The body of a history action or a notes write, as an object (an empty body is `{}`). Read through http.ts
 * `readBody`, so it takes the copy the router's command check stashed (#12); its replies are the ones this reader
 * always gave: 400 `Request body too large` over {@link MAX_BODY}, 400 `Send a JSON object` for anything else.
 */
async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw: string;
  try {
    raw = await readBody(req, { maxBytes: MAX_BODY });
  } catch (e) {
    if (e instanceof BodyTooLargeError) throw new ActionError(400, "invalid-request", "Request body too large");
    throw e;
  }
  const text = raw.trim();
  if (!text) return {};
  try {
    const v: unknown = JSON.parse(text);
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw new ActionError(400, "invalid-request", "Send a JSON object");
}

/** The newest saved session that still starts from HEAD, if any. */
export async function resumable(root: string): Promise<Session | undefined> {
  const head = await headOf(root);
  if (!head) return undefined;
  const list = await core.listSessions(root).catch(() => [] as Session[]);
  // The session the canvas was last switched to (#493), else the newest.
  const when = (x: Session) => (x.activeAt && x.activeAt > x.createdAt ? x.activeAt : x.createdAt);
  return (
    list
      // A design's folder is its own: nothing else moves its HEAD.
      .filter((x) => x.design || x.base === head)
      .sort((a, b) => when(a).localeCompare(when(b)))
      .pop()
  );
}

export function createSessionState(root: string, nameOrOpts: string | SessionStateOptions = {}): SessionState {
  const o: SessionStateOptions = typeof nameOrOpts === "string" ? { name: nameOrOpts } : nameOrOpts;
  const name = o.name ?? "Design session";
  let session: Session | undefined;
  let starting: Promise<Session> | undefined;
  let navigating = false;
  const busyChecks: Array<() => boolean> = [];
  const pending = new Set<Promise<unknown>>();
  const defaultPrReader = githubPrReader();
  /** Steps with screenshots in flight (#1369), with how many. */
  const pendingSteps = new Map<number, number>();

  const loading: Promise<void> =
    o.resume === false
      ? Promise.resolve()
      : resumable(root).then(
          async (s) => {
            if (s && !session) {
              session = s;
              await syncHistory(s);
            }
          },
          () => undefined,
        );

  /** Per-step diffs cached by commit pair (checkpoints are immutable commits). */
  const diffCache = new Map<string, core.FileDiff[]>();

  /** Rebuild the chain-editing history from the steps up to the current one. */
  async function syncHistory(s: Session): Promise<void> {
    const h = o.history;
    if (!h) return;
    h.clear();
    for (const n of core.liveSteps(s)) {
      const c = s.checkpoints[n]!;
      if (!c.prompt) continue;
      let files: string[] = [];
      let diffs: core.FileDiff[] | undefined;
      try {
        if (s.cur - n < HISTORY_DIFF_STEPS) {
          const key = `${s.root}\0${s.checkpoints[n - 1]!.sha}\0${c.sha}`;
          diffs = diffCache.get(key);
          if (!diffs) {
            diffs = await core.stepDiff(s, n);
            if (diffCache.size > 500) diffCache.clear();
            diffCache.set(key, diffs);
          }
          files = diffs.map((d) => d.file);
        } else files = await core.changedFiles(s, n - 1, n);
      } catch {
        /* keep the prompt without files */
      }
      h.add(
        core.historyStep({
          prompt: c.prompt,
          ...(c.src ? { src: c.src } : {}),
          ...(c.component ? { component: c.component } : {}),
          ...(c.summary ? { summary: c.summary } : {}),
          files,
          ...(diffs ? { diffs } : {}),
        }),
      );
    }
  }

  const ensure = async (): Promise<Session> => {
    await loading;
    if (session) return session;
    starting ??= core.createSession(root, { name }).then(
      (s) => (session = s),
      (e: unknown) => {
        starting = undefined;
        throw e;
      },
    );
    return starting;
  };

  /** Move the working tree to step `to`, reporting which files changed on disk. */
  async function move(s: Session, to: number, what: string, run: () => Promise<unknown>): Promise<ActionResult> {
    const from = s.cur;
    const changed = from === to ? [] : await core.changedStatuses(s, to, from).catch(() => [] as Array<{ file: string; status: string }>);
    try {
      await run();
    } catch (e) {
      if (e instanceof core.SessionConflictError) throw new ActionError(409, "conflict", conflictMessage(e, what), e.files);
      throw e;
    }
    await syncHistory(s);
    // Files present at `from` but not at `to` were removed; the rest were restored.
    const removed = changed.filter((d) => d.status === "A").map((d) => d.file);
    const restored = changed.filter((d) => d.status !== "A").map((d) => d.file);
    return {
      status: 200,
      body: { ok: true, files: [...restored, ...removed].sort(), restored, removed, session: await publicSessionWithFiles(s) },
    };
  }

  /** Changes, "Undo this change": reverse-apply steps (1..cur) to the current files as one new `revert` step. */
  async function revert(s: Session, body: Record<string, unknown>): Promise<ActionResult> {
    const raw = Array.isArray(body.steps) ? (body.steps as unknown[]) : body.n !== undefined ? [body.n] : [];
    const steps = [...new Set(raw)];
    if (!steps.length || steps.some((n) => typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > s.cur)) {
      const range = s.cur >= 1 ? `1..${s.cur}` : "none";
      throw new ActionError(400, "invalid-request", `Pick the steps to undo as n or steps (steps whose change is in the files: ${range}).`);
    }
    const ns = (steps as number[]).sort((a, b) => a - b);
    const cps = ns.map((n) => s.checkpoints[n]!);
    const title = (c: core.Checkpoint) => (c.prompt ?? c.summary ?? c.kind).replace(/\s+/g, " ").trim().slice(0, 80);
    const summary = ns.length === 1 ? `Undid change ${ns[0]}: ${title(cps[0]!)}` : `Undid changes ${ns.join(", ")}`;
    const routes = new Set(cps.map((c) => c.route));
    const route = routes.size === 1 ? cps[0]!.route : undefined;
    let changed: core.FileDiff[];
    try {
      const from = s.cur;
      await core.revertSteps(s, ns, { kind: "revert", summary, reverts: ns, ...(route ? { route } : {}) });
      changed = await core.diff(s, from, s.cur).catch(() => []);
    } catch (e) {
      if (e instanceof core.SessionConflictError) throw new ActionError(409, "conflict", conflictMessage(e, `undo change ${ns.join(", ")}`), e.files);
      if (e instanceof RangeError) throw new ActionError(400, "invalid-request", e.message);
      if (e instanceof Error && e.message.startsWith("Nothing to undo")) throw new ActionError(409, "nothing-to-undo", e.message);
      throw e;
    }
    await syncHistory(s);
    const removed = changed.filter((d) => d.status === "deleted").map((d) => d.file);
    const restored = changed.filter((d) => d.status !== "deleted").map((d) => d.file);
    return {
      status: 200,
      body: { ok: true, files: [...restored, ...removed].sort(), restored, removed, reverted: ns, step: s.cur, session: await publicSessionWithFiles(s) },
    };
  }

  /** Fork (#493): a new session sharing the current one's steps up to n, then switch to it. Switch: to another session. */
  async function forkOrSwitch(action: "fork" | "switch", body: Record<string, unknown>): Promise<ActionResult> {
    const s = session;
    if (!s) throw new ActionError(409, "no-session", "No edits yet: make one first.");
    let to: Session;
    if (action === "fork") {
      // #1378: `id` forks another session (from its card); it must start from the checked-out commit to be opened.
      let src = s;
      if (typeof body.id === "string" && body.id && body.id !== s.id) {
        const id = body.id;
        const found = (await switchable(root, s)).find((x) => x.id === id);
        if (!found) throw new ActionError(404, "no-session", `No session ${id} that can be opened on these files.`);
        src = found;
      }
      const n = body.n === undefined ? src.cur : stepNumber(body, src, 0);
      const forkName = typeof body.name === "string" && body.name.trim() ? body.name : undefined;
      to = await core.forkSession(root, src.id, { atStep: n, ...(forkName ? { name: forkName } : {}) });
    } else {
      if (typeof body.id !== "string" || !body.id) throw new ActionError(400, "invalid-request", "Send the id of the session to switch to.");
      if (body.id === s.id) throw new ActionError(409, "same-session", "That session is already on the canvas.");
      const id = body.id;
      const found = (await switchable(root, s)).find((x) => x.id === id);
      if (!found) throw new ActionError(404, "no-session", `No session ${id} in this project.`);
      to = found;
    }
    const { restored, removed } = await core.filesBetween(s, to).catch(() => ({ restored: [] as string[], removed: [] as string[] }));
    try {
      await core.switchSession(s, to);
    } catch (e) {
      if (action === "fork") await core.deleteSession(to).catch(() => undefined);
      if (e instanceof core.SessionBusyError) throw new ActionError(409, "busy", e.message);
      if (e instanceof core.SessionConflictError)
        throw new ActionError(409, "conflict", conflictMessage(e, action === "fork" ? "fork here" : "switch sessions"), e.files);
      throw e;
    }
    session = to;
    starting = undefined;
    await syncHistory(to);
    return {
      status: 200,
      body: { ok: true, files: [...restored, ...removed].sort(), restored, removed, session: await publicSessionWithFiles(to) },
    };
  }

  /** Any saved session of the repo by id (#1378), the current one included; 404 when there is none. */
  async function findSession(id: string): Promise<Session> {
    if (session?.id === id) return session;
    const found = (await core.listSessions(root).catch(() => [] as Session[])).find((x) => x.id === id);
    if (!found) throw new ActionError(404, "no-session", `No session ${id} in this project.`);
    return found;
  }

  /**
   * `POST /api/session/discard` (#1378): remove a session's local data. The session on the canvas
   * is left first, so the files never show a session that no longer exists: to the most recently
   * used other session, else back to its own start. A conflict (hand edits) discards nothing.
   */
  async function discard(body: Record<string, unknown>): Promise<ActionResult> {
    if (typeof body.id !== "string" || !body.id) throw new ActionError(400, "invalid-request", "Send the id of the session to discard.");
    const target = await findSession(body.id);
    let restored: string[] = [];
    let removed: string[] = [];
    if (target.id === session?.id) {
      const s = session;
      const when = (x: Session) => (x.activeAt && x.activeAt > x.createdAt ? x.activeAt : x.createdAt);
      const next = (await switchable(root, s))
        .filter((x) => x.id !== s.id)
        .sort((a, b) => when(a).localeCompare(when(b)))
        .pop();
      try {
        if (next) {
          ({ restored, removed } = await core.filesBetween(s, next).catch(() => ({ restored: [] as string[], removed: [] as string[] })));
          await core.switchSession(s, next);
        } else if (s.cur !== 0) {
          const changed = await core.diff(s, 0, s.cur).catch(() => [] as core.FileDiff[]);
          await core.goTo(s, 0);
          removed = changed.filter((d) => d.status === "added").map((d) => d.file);
          restored = changed.filter((d) => d.status !== "added").map((d) => d.file);
        }
      } catch (e) {
        if (e instanceof core.SessionBusyError) throw new ActionError(409, "busy", e.message);
        if (e instanceof core.SessionConflictError) throw new ActionError(409, "conflict", conflictMessage(e, "discard this session"), e.files);
        throw e;
      }
      session = next;
      starting = undefined;
      if (next) await syncHistory(next);
      else o.history?.clear();
    }
    await core.discardSession(target);
    return {
      status: 200,
      body: {
        ok: true,
        discarded: target.id,
        files: [...restored, ...removed].sort(),
        restored,
        removed,
        session: session ? await publicSessionWithFiles(session) : null,
      },
    };
  }

  /** `POST /api/session/star` (#1378): star a step of the current session with a one-line reason, or remove the star. */
  async function star(body: Record<string, unknown>): Promise<ActionResult> {
    const s = session;
    if (!s) throw new ActionError(409, "no-session", "No edits yet: make one first.");
    const n = stepNumber(body, s, 1);
    if (body.reason !== null && (typeof body.reason !== "string" || !body.reason.trim()))
      throw new ActionError(400, "invalid-request", "Send reason: one line saying why this change matters (or null to remove the star).");
    await core.starStep(s, n, body.reason);
    return { status: 200, body: { ok: true, files: [], session: await publicSessionWithFiles(s) } };
  }

  /** `GET /api/session/overview` (#1378): a card per session, the canvas's first, then the most recently changed. */
  async function overview() {
    const [head, list, baseRef] = await Promise.all([headOf(root), core.listSessions(root).catch(() => [] as Session[]), checkBaseRef()]);
    // The current session object is the live one (its steps may be newer than what a read from disk raced with).
    const all = list.map((x) => (session && x.id === session.id ? session : x));
    const prReader = o.prReader === undefined ? defaultPrReader : o.prReader;
    const cards = await Promise.all(all.map((x) => sessionCard(x, { currentId: session?.id, head, prReader, baseRef })));
    return cards.sort((a, b) => Number(b.current) - Number(a.current) || b.updatedAt.localeCompare(a.updatedAt));
  }

  /** The branch the cards' design check compares with: the option, else the checked-out branch, else `main`. */
  async function checkBaseRef(): Promise<string> {
    if (o.baseRef) return o.baseRef;
    return new Promise<string>((ok) =>
      execFile("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd: root }, (err, out) => ok(err || !out.trim() ? "main" : out.trim())),
    );
  }

  /** `POST /api/session/checkpoint` (#990): the files as they are now become one named step. */
  async function recordStep(body: Record<string, unknown>): Promise<ActionResult> {
    const opt = (k: string, max: number): string | undefined => {
      const v = body[k];
      if (v === undefined || v === null) return undefined;
      if (typeof v !== "string") throw new ActionError(400, "invalid-request", `${k} must be a string.`);
      return v.trim().slice(0, max) || undefined;
    };
    const summary = opt("summary", MAX_SUMMARY * 4)
      ?.replace(/\s+/g, " ")
      .slice(0, MAX_SUMMARY);
    if (!summary) throw new ActionError(400, "invalid-request", "Send summary: one line naming the change.");
    const prompt = opt("prompt", MAX_PROMPT);
    const src = opt("src", 500);
    const route = opt("route", 500);
    // #141: the outside agent that made the edits (record_step sends its MCP client's name) and its model.
    const agent = opt("agent", 100);
    const model = opt("model", 100);
    const s = await ensure().catch((e: unknown) => {
      throw new ActionError(500, "session-failed", (e as Error).message);
    });
    const files = await core.handEditedFiles(s);
    if (!files.length) {
      throw new ActionError(
        409,
        "no-changes",
        s.cur === 0 && s.checkpoints.length === 1
          ? "Nothing to record: the files are the session's starting point (the session started now, with them). Make the change, then record it."
          : "Nothing to record: the files are the same as the current History step.",
      );
    }
    await core.checkpoint(s, {
      kind: "manual",
      summary,
      ...(prompt ? { prompt } : {}),
      ...(src ? { src } : {}),
      ...(route ? { route } : {}),
      ...(agent || model ? { author: { ...(agent ? { agent } : {}), ...(model ? { model } : {}) } } : {}),
    });
    await syncHistory(s);
    return { status: 200, body: { ok: true, files, session: await publicSessionWithFiles(s) } };
  }

  async function run(action: string, body: Record<string, unknown>): Promise<ActionResult> {
    // Only for the designs API: the files go to GitHub and are committed there, so what comes next starts from them.
    if (action === "publish" && !(await (body as { work: () => Promise<boolean> }).work()))
      return { status: 200, body: { ok: true, files: [], session: session ? await publicSessionWithFiles(session) : null } };
    if (action === "new" || action === "publish") {
      const n = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 120) : name;
      let s: Session;
      try {
        s = await core.createSession(root, { name: n });
      } catch (e) {
        throw new ActionError(500, "session-failed", (e as Error).message);
      }
      session = s;
      starting = undefined;
      await syncHistory(s);
      return { status: 200, body: { ok: true, files: [], session: publicSession(s, [undefined]) } };
    }
    if (action === "rename") {
      if (typeof body.name !== "string" || !body.name.trim()) throw new ActionError(400, "invalid-request", "Send a non-empty name.");
      // #1378: `id` renames another session (from its card); the canvas's session is not touched.
      if (typeof body.id === "string" && body.id && body.id !== session?.id) {
        const other = await findSession(body.id);
        await core.renameSession(other, body.name);
        return { status: 200, body: { ok: true, files: [], session: session ? await publicSessionWithFiles(session) : null } };
      }
      const s = await ensure().catch((e: unknown) => {
        throw new ActionError(500, "session-failed", (e as Error).message);
      });
      await core.renameSession(s, body.name);
      return { status: 200, body: { ok: true, files: [], session: await publicSessionWithFiles(s) } };
    }
    if (action === "fork" || action === "switch") return forkOrSwitch(action, body);
    if (action === "checkpoint") return recordStep(body);
    if (action === "discard") return discard(body);
    if (action === "star") return star(body);
    const s = session;
    if (action === "undo") {
      const to = s && core.undoTarget(s);
      if (!s || to === undefined) throw new ActionError(409, "nothing-to-undo", "There is nothing to undo.");
      return move(s, to, "undo", () => core.undo(s));
    }
    if (action === "redo") {
      const to = s && core.redoTarget(s);
      if (!s || to === undefined) throw new ActionError(409, "nothing-to-redo", "There is nothing to redo.");
      return move(s, to, "redo", () => core.redo(s));
    }
    // Reset to main / Start over: every file back to the session's start, with a copy kept (a session is made when none yet).
    if (action === "goto" && body.discard === true && (body.n === 0 || body.n === undefined)) {
      const here = await ensure().catch((e: unknown) => {
        throw new ActionError(500, "session-failed", (e as Error).message);
      });
      const report = await core.resetToStart(here);
      await syncHistory(here);
      return {
        status: 200,
        body: {
          ok: true,
          files: [...report.restored, ...report.removed].sort(),
          restored: report.restored,
          removed: report.removed,
          ...(report.recovered ? { recovered: report.recovered } : {}),
          session: await publicSessionWithFiles(here),
        },
      };
    }
    // Only for the designs API, like "update" and "copy" below: files `write` puts in this folder, as one step.
    if (action === "write") {
      const here = await ensure();
      const { summary, write } = body as { summary: string; write: () => Promise<string[]> };
      if ((await core.handEditedFiles(here)).length) await core.checkpoint(here, { kind: "manual", summary: "Edits made outside Inspa" });
      const files = await write().catch((e: unknown) => {
        if (e instanceof core.SessionConflictError) throw new ActionError(409, "conflict", e.message, e.files);
        throw e;
      });
      if (files.length) await core.checkpoint(here, { kind: "manual", summary });
      await syncHistory(here);
      return { status: 200, body: { ok: true, files, session: await publicSessionWithFiles(here) } };
    }
    if (!s) throw new ActionError(409, "no-session", "No edits yet: make one first.");
    if (action === "goto") {
      const n = stepNumber(body, s, 0);
      let from = s.cur;
      const moved = await move(s, n, `jump to step ${n}`, async () => (from = await core.goBackTo(s, n)));
      return { ...moved, body: { ...moved.body, from } };
    }
    if (action === "drop") {
      const n = stepNumber(body, s, 1);
      // Dropping a step at or before the current one changes the files; a later one doesn't.
      const from = s.cur;
      let before: core.FileDiff[] = [];
      if (from >= n) before = await core.stepDiff(s, n).catch(() => []);
      try {
        await core.dropStep(s, n);
      } catch (e) {
        if (e instanceof core.SessionConflictError) throw new ActionError(409, "conflict", conflictMessage(e, `drop step ${n}`), e.files);
        throw e;
      }
      // Before / after (#1369): the dropped change's shots go with it, and so do those of the steps
      // rebuilt after it (they show a state that no longer exists).
      await Promise.all([...pending]);
      await core.dropShotsFrom(s, n).catch(() => undefined);
      await syncHistory(s);
      // The step's own change was reversed: files it added are gone, the rest restored.
      const removed = before.filter((d) => d.status === "added").map((d) => d.file);
      const restored = before.filter((d) => d.status !== "added").map((d) => d.file);
      return {
        status: 200,
        body: { ok: true, files: [...restored, ...removed].sort(), restored, removed, session: await publicSessionWithFiles(s) },
      };
    }
    if (action === "revert") return revert(s, body);
    // Only for the designs API: SESSION_ACTIONS leaves them out, so no session route reaches them.
    if (action === "update" || action === "copy") {
      try {
        let files: string[];
        if (action === "copy") {
          await core.copyChange(s, body as unknown as core.CopyChange);
          files = await core.changedFiles(s, s.cur - 1, s.cur);
        } else files = await core.updateDesign(s);
        await syncHistory(s);
        return { status: 200, body: { ok: true, files, session: await publicSessionWithFiles(s) } };
      } catch (e) {
        if (e instanceof core.SessionConflictError) throw new ActionError(409, "conflict", e.message, e.files);
        if (e instanceof core.DesignError) throw new ActionError(409, e.reason, e.message);
        throw e;
      }
    }
    throw new ActionError(404, "invalid-request", `Unknown history action: ${action}`);
  }

  const isBusy = () => navigating;

  async function act(action: string, body: Record<string, unknown> = {}): Promise<ActionResult> {
    await loading;
    if (navigating || core.isEditRunning(root) || busyChecks.some((c) => c())) {
      return {
        status: 409,
        body: { ok: false, reason: "busy", error: "An edit is still running. Wait for it to finish, then try again." },
      };
    }
    navigating = true;
    const before = session ? { id: session.id, cur: session.cur } : undefined;
    try {
      const result = await run(action, body);
      const moved = o.events ? stepMovedEvent(action, result, before) : undefined;
      if (o.events && moved) {
        try {
          o.events.publish(moved);
        } catch {
          /* an event the bus refuses never fails the move */
        }
      }
      return result;
    } catch (e) {
      if (e instanceof ActionError) {
        return {
          status: e.status,
          body: { ok: false, reason: e.reason, error: e.message, ...(e.files ? { files: e.files } : {}) },
        };
      }
      return { status: 500, body: { ok: false, reason: "session-failed", error: e instanceof Error ? e.message : String(e) } };
    } finally {
      navigating = false;
    }
  }

  return {
    current: () => session,
    ready: () => loading,
    isBusy,
    alsoBusyWhen: (check) => void busyChecks.push(check),
    act,
    track(p, step) {
      if (step !== undefined) pendingSteps.set(step, (pendingSteps.get(step) ?? 0) + 1);
      const done = p
        .catch(() => undefined)
        .finally(() => {
          pending.delete(done);
          if (step === undefined) return;
          const left = (pendingSteps.get(step) ?? 1) - 1;
          if (left > 0) pendingSteps.set(step, left);
          else pendingSteps.delete(step);
        });
      pending.add(done);
    },
    ensure,
    handle(req, res) {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      if (path === "/api/session/shots" || path.startsWith(SHOT_PREFIX)) {
        if (req.method !== "GET" && req.method !== "HEAD") {
          sendJson(res, 405, { error: "Use GET" });
          return true;
        }
        if (path === "/api/session/shots") {
          // `?wait=0` (#1369): what there is now, with the steps still being shot marked pending.
          const now = new URL(req.url ?? "/", "http://x").searchParams.get("wait") === "0";
          (now ? Promise.resolve() : Promise.all([...pending]))
            .then(() => publicShots(session, now ? new Set(pendingSteps.keys()) : undefined))
            .then(
              (body) => sendJson(res, 200, body),
              (e: unknown) => sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) }),
            );
          return true;
        }
        const [id = "", name = "", ...rest] = path
          .slice(SHOT_PREFIX.length)
          .split("/")
          .map((p) => {
            try {
              return decodeURIComponent(p);
            } catch {
              return "";
            }
          });
        const file = rest.length ? null : core.shotPath(root, id, name);
        if (!file || !existsSync(file)) {
          sendJson(res, 404, { error: "No such screenshot" });
          return true;
        }
        res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
        if (req.method === "HEAD") res.end();
        else createReadStream(file).pipe(res);
        return true;
      }
      if (path === NOTES_PATH || path.startsWith(`${NOTES_PATH}/`)) {
        const op = path === NOTES_PATH ? (req.method === "GET" ? "list" : "add") : path.slice(NOTES_PATH.length + 1);
        if (!["list", "add", "update", "delete", "sync", "reply"].includes(op)) return false;
        if (op === "list" ? req.method !== "GET" : req.method !== "POST") {
          sendJson(res, 405, { error: op === "list" ? "Use GET or POST" : "Use POST" });
          return true;
        }
        const work = async (): Promise<ActionResult> => {
          await loading;
          if (op === "list") return { status: 200, body: { notes: session ? await core.listNotes(session) : [], you: core.gitUserName(root) ?? null } };
          const body = await readJson(req);
          if (op === "add") {
            const s = await ensure();
            const note = await core.addNote(s, {
              src: body.src as string,
              text: body.text as string,
              ...(typeof body.component === "string" ? { component: body.component } : {}),
              ...(typeof body.nth === "number" ? { nth: body.nth } : {}),
              ...(typeof body.route === "string" ? { route: body.route } : {}),
              ...(typeof body.author === "string" ? { author: body.author } : core.gitUserName(root) ? { author: core.gitUserName(root)! } : {}),
              ...(Array.isArray(body.mentions) ? { mentions: body.mentions as string[] } : {}),
            });
            return { status: 200, body: { ok: true, note, notes: await core.listNotes(s) } };
          }
          const s = session;
          if (op === "sync") {
            if (!Array.isArray(body.present) || body.present.some((x) => typeof x !== "string"))
              throw new ActionError(400, "invalid-request", "Send present: the data-inspa-src values on the page.");
            if (!s) return { status: 200, body: { ok: true, notes: [] } };
            const route = typeof body.route === "string" ? body.route : undefined;
            return { status: 200, body: { ok: true, notes: await core.syncNotes(s, body.present as string[], route) } };
          }
          if (typeof body.id !== "string" || !body.id) throw new ActionError(400, "invalid-request", "Send the note's id.");
          if (!s) throw new ActionError(404, "no-note", `No note ${body.id} in this session.`);
          if (op === "delete") {
            if (!(await core.deleteNote(s, body.id))) throw new ActionError(404, "no-note", `No note ${body.id} in this session.`);
            return { status: 200, body: { ok: true, notes: await core.listNotes(s) } };
          }
          if (op === "reply") {
            const note = await core.replyNote(s, body.id, {
              text: body.text as string,
              ...(typeof body.author === "string" ? { author: body.author } : core.gitUserName(root) ? { author: core.gitUserName(root)! } : {}),
              ...(Array.isArray(body.mentions) ? { mentions: body.mentions as string[] } : {}),
            });
            return { status: 200, body: { ok: true, note, notes: await core.listNotes(s) } };
          }
          const note = await core.updateNote(s, body.id, {
            ...(typeof body.resolvedBy === "string" ? { resolvedBy: body.resolvedBy } : {}),
            ...(body.text !== undefined ? { text: body.text as string } : {}),
            ...(body.src !== undefined ? { src: body.src as string } : {}),
            ...(body.resolved !== undefined ? { resolved: body.resolved as boolean } : {}),
            ...(body.sent === true ? { sent: true } : {}),
          });
          return { status: 200, body: { ok: true, note, notes: await core.listNotes(s) } };
        };
        work().then(
          (r) => sendJson(res, r.status, r.body),
          (e: unknown) => {
            if (e instanceof ActionError) sendJson(res, e.status, { ok: false, reason: e.reason, error: e.message });
            else if (e instanceof core.NoteError)
              sendJson(res, /^No note/.test(e.message) ? 404 : 400, {
                ok: false,
                reason: /^No note/.test(e.message) ? "no-note" : "invalid-request",
                error: e.message,
              });
            else sendJson(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) });
          },
        );
        return true;
      }
      if (path === HISTORY_PATH) {
        if (req.method !== "GET") {
          sendJson(res, 405, { error: "Use GET" });
          return true;
        }
        loading
          .then(() => publicHistory(session))
          .then(
            (body) => sendJson(res, 200, body),
            (e: unknown) => sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) }),
          );
        return true;
      }
      if (path === DIFF_PATH) {
        if (req.method !== "GET") {
          sendJson(res, 405, { error: "Use GET" });
          return true;
        }
        const query = new URL(req.url ?? "/", "http://x").searchParams;
        loading
          .then(() => sessionDiff(session, query))
          .then(
            (diffs) => sendJson(res, 200, { diffs }),
            (e: unknown) =>
              e instanceof ActionError
                ? sendJson(res, e.status, { ok: false, reason: e.reason, error: e.message, ...(e.files ? { files: e.files } : {}) })
                : sendJson(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) }),
          );
        return true;
      }
      if (path === LIST_PATH) {
        if (req.method !== "GET") {
          sendJson(res, 405, { error: "Use GET" });
          return true;
        }
        loading
          .then(() => switchable(root, session))
          .then(
            (list) => sendJson(res, 200, { sessions: list.map((x) => sessionSummary(x, session?.id)) }),
            (e: unknown) => sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) }),
          );
        return true;
      }
      if (path === OVERVIEW_PATH) {
        if (req.method !== "GET") {
          sendJson(res, 405, { error: "Use GET" });
          return true;
        }
        loading.then(overview).then(
          (cards) => sendJson(res, 200, { sessions: cards }),
          (e: unknown) => sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) }),
        );
        return true;
      }
      if (path.startsWith(ACTION_PREFIX)) {
        const action = path.slice(ACTION_PREFIX.length);
        if (!(SESSION_ACTIONS as readonly string[]).includes(action)) return false;
        if (req.method !== "POST") {
          res.writeHead(405, { allow: "POST", "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "Use POST" }));
          return true;
        }
        readJson(req)
          .then((body) => act(action, body))
          .then(
            (r) => sendJson(res, r.status, r.body),
            (e: unknown) =>
              e instanceof ActionError
                ? sendJson(res, e.status, { ok: false, reason: e.reason, error: e.message })
                : sendJson(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) }),
          );
        return true;
      }
      if (path !== "/api/session") return false;
      if (req.method !== "GET") {
        sendJson(res, 405, { error: "Use GET" });
        return true;
      }
      loading
        .then(() => (session ? publicSessionWithFiles(session) : null))
        .then(
          (body) => sendJson(res, 200, { session: body }),
          (e: unknown) => sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) }),
        );
      return true;
    },
  };
}
