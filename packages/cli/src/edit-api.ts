/**
 * The edit API (#9): `POST /api/edit` and `POST /api/edit/cancel`.
 *
 *   POST /api/edit  { selection: { src, component?, usage?, props?, also?: [{ src, component?, usage?, props?, scope?, definition?, uses? }] }, prompt, route? }
 *   (`also`, #257: the other elements of a multi-selection; the same request applies to each, as one step.
 *   #1368: an `also` entry with `scope: "component"` is a shared component edited at its definition.
 *   #1367: elements in several files run as one agent call per file at the same time, at most 4; they
 *   still land as one step. The stream then has `group` events (`{ index, of, file, elements, state }`)
 *   and `agent-output` events carry `group: { index, file }`; `done` (and the JSON answer) carry
 *   `groups: [{ file, elements, ok, changed, summary?, error?, durationMs }]` and, when a call failed
 *   (its files were put back, the others landed), `partial: true`.)
 *   `images?: [{ mediaType: "image/png" | "image/jpeg" | "image/webp", data: <base64>, name? } | { ref: "t3/0" }]`
 *   (#269): reference images for this edit, passed to the agent (Claude: image content blocks). At most
 *   MAX_EDIT_IMAGES, each at most MAX_EDIT_IMAGE_BYTES decoded; `ref` reuses an earlier thread entry's image
 *   (Retry / Edit and rerun). Kept with the chat, see thread.ts.
 *   `marks?: [{ n, kind: "pen" | "box" | "arrow" | "note", text?, src?, component?, tag?, rect? }]` (#734, Draw
 *   on the page): the marks the designer drew, each with the element under it; added to the agent context
 *   as `marks` (at most MAX_DRAWN_MARKS). The annotated screenshot comes as an ordinary reference image.
 *   `asset?: { name, mediaType: "image/svg+xml" | "image/png" | "image/jpeg" | "image/webp", data: <base64> }`
 *   (#296, "Use here"): a dropped icon/image. It is checked (2 MB cap, no scripts in SVGs), written
 *   into the assets folder under a new name as part of this edit, and the agent gets its path.
 *   `oneFix?: true` (#443, RN-10 "The agent tries one fix itself first"): when the agent's step fails, it is sent
 *   back once with the error, in the same step, before the failure card; a fix that fails too says `triedFix`.
 *   `plan?: { steps: string[], answers?: [{ question, answer }] }` (#736, Plan first): the plan the
 *   designer approved after `POST /api/edit-plan`; the agent carries it out as this one edit.
 *   `screen?: { route, page?, own? }` (#1138, SR-2): the prompt is aimed at this screen. The server resolves its page,
 *   own files and shared files (core `screenScope`: route discovery plus a bounded import walk; `own` is a hint that can
 *   only narrow it). With no selection, or the route's declaration as the selection, the run is anchored on the page and
 *   scoped to it and its exclusive imports; the router, layouts and shared components are named read-only. The
 *   `context` event's `scope` lists the files it may edit. A route with no page and no selection is refused (400).
 *   `fromHeldStep?: <runId>` (#443, RN-10 `fix`): start from the step that failed run held back, once the designer
 *   picked `fix` on its failure card (`POST /api/runs/resolve`); 409 `not-fixed` otherwise. The held step's files are
 *   written first (refused, nothing written, when one changed since); if this run fails too they go back again.
 *
 *   `mode?: "ask" | "visual" | "auto" | { visualOnly?, approval?: { maxFiles? } }` (#1009, E10 › CM-3e): the run's
 *   leash. It is over `.inspa/controls.json` for this run only (the prompt's Visual only rule and the Ask first hold
 *   below follow it) and is never written to disk; left out, the project's controls apply.
 *
 * `route` (here and on /api/text-edit and /api/prop-edit, #264) is the app path the
 * designer was on; the session step records it so History can reopen that page.
 *
 * Runs `runEdit` from @inspa/core (context builder + the configured agent) in the
 * project root. Two response modes, picked by the `Accept` header:
 *
 * - `Accept: application/x-ndjson` → 200 and a stream of `EditEvent`s, one JSON
 *   object per line, ending with a `done` or `error` event. The UI uses this to show
 *   progress. Closing the connection early does not cancel the job (a UI reload picks it
 *   up again from the thread, #266); `POST /api/edit/cancel` does.
 * - anything else → waits, then answers with one JSON object:
 *   `{ ok: true, jobId, message, files, diffs?, findings?, durationMs }` (200), or
 *   `{ ok: false, error, reason, files }` with 400 / 409 / 504 / 500.
 *
 * Chain editing (#207): every completed edit that changed files is remembered (an
 * in-memory `EditHistory` for this server run), and the next edit's agent gets those
 * steps, newest first and capped at ~4 KB, so "bigger" or "now the footer too" work.
 * Send `fresh: true` with an edit to forget them first ("start fresh" in the UI). A
 * successful undo forgets the step it reverted. `done` events and the JSON answer
 * carry `history: <number of earlier steps the agent was given>`.
 *
 * Visual compare (#214): with `shots` set and a design session running, the app is
 * screenshotted (page + selected element) right before the agent starts and again once
 * the step is checkpointed. The "after" shots are taken in the background, so `done`
 * isn't delayed; `GET /api/session/shots` waits for them. Without a screenshot browser
 * the edit runs as usual and the step records why it has no screenshots.
 *
 * Chats (#256): every edit is also a message in one of the design's chats, with its
 * steps and result, for the chat panel (see thread.ts, chats-api.ts). Send `chat: <id>` to say
 * which; the agent then gets that chat's earlier messages as its history. All of them:
 *
 *   GET /api/session/thread → { session, entries }
 *
 * The NDJSON stream starts with `{ type: "thread", id, chat }` (the entry's id and its chat's) and
 * the JSON answer carries `thread: id` and `chat`. Send `replaces: <entry id>` with an edit ("Edit and rerun") to mark
 * that entry as replaced by this one.
 *
 * The other edit routes (#957) live in `edit-routes/` and are registered in edit-routes.ts:
 * text-edit.ts (`/api/text`, `/api/text-edit`), prop-edit.ts (`/api/props`, `/api/prop-edit`,
 * `/api/link`), insert-move.ts (`/api/insert`, `/api/move`, `/api/structure`,
 * `/api/create-component`), wrap.ts (`/api/wrap`, `/api/unwrap`), assets.ts (`/api/assets`,
 * `/api/fonts`), tokens.ts (`/api/make-token`, `/api/tokens/value`), usages.ts (`/api/usages`),
 * undo.ts (`/api/undo`) and detach.ts (`/api/detach`, #495). They share this API's busy flag,
 * undo point and history (edit-routes/shared.ts). This file also serves `POST /api/prototypes` (#436) and the thread.
 *
 * Ask first (#142): an edit over the designer's ask-first rules (`approval` in `.inspa/controls.json`: more than
 * `maxFiles` files, a new dependency, a locked element; with `visualOnly` on, a change to behaviour, #239) does not
 * land. Its step is held on `refs/inspa/runs/<jobId>`,
 * the files stay as they were, no session step is made, and `done` (and the JSON answer) carry `needsApproval`:
 *
 *   GET  /api/runs/held          → { runs: [{ id, at, prompt, reasons, files, locked?, dependencies?, summary? }] }
 *   POST /api/runs/approve { id } → { ok: true, id, files, step? }: the files are written and the step is recorded
 *        (409 `conflict` with `files` when one changed since, nothing written; 404 `not-found`; 409 `busy`)
 *   POST /api/runs/reject  { id } → { ok: true, id }: dropped, the files are not touched (404 `not-found`)
 *
 * Validation failures (bad JSON, missing `selection.src` or `prompt`) are always a
 * plain 400 JSON response, and a busy root is always 409, in both modes.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { AnswerRunRequestSchema, AskRunRequestSchema, MAX_QUICK_ANSWERS, ResolveRunRequestSchema, saidWords, type EditStreamItem } from "@inspa/protocol";
import type { EventBus } from "./event-bus.js";
import type { ExtraServer } from "@inspa/agents";
import { lookServer } from "./inspa-command.js";
import { mcpServers } from "./mcp-servers.js";
import { openComments } from "./mcp/tools/notes.js";
import { checkViews, pageRenderer } from "./check-render.js";
import { pinnedRecipes } from "./pinned-state.js";
import { describeIssues } from "./command-check.js";
import { editInCopy } from "./edit-in-copy.js";
import { RunDesk, type DeskItem } from "./runs-desk.js";
import type { SessionState } from "./session-state.js";
import { ChatError, progressLine, Thread, type ChatPage } from "./thread.js";
import { CHAT_STATUS, createChatsApi } from "./chats-api.js";
import { staticPageRoutes } from "./routes/app-routes.js";
import { isStaticProject } from "./static/project.js";
import {
  afterPrototypeRun,
  changeTarget,
  draftImportWarning,
  draftPromptLibrary,
  listPrototypes,
  MAX_PROTOTYPE_NAME,
  nameFromPrompt,
  prototypeChangePrompt,
  prototypeImportWarning,
  prototypePrompt,
  prototypeSeed,
  prototypeTakeFile,
  prototypeTakePrompt,
  prototypeTakes,
  prototypeTarget,
  queuePrototypeShot,
  recordPrototypeAsk,
  reloadTailwind,
  type DraftImportWarning,
  type PrototypeAsk,
  type PrototypeInfo,
  type PrototypeSketch,
  parseSketchBlocks,
  sketchFile,
} from "./prototypes.js";
import type { PrototypeDoc } from "@inspa/protocol";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join as joinPath, relative } from "node:path";
import { installPackages } from "./library-add.js";
import {
  startStepShots,
  sharedStepShooter,
  sharedScreenshotBrowser,
  type StepShooter,
  checkpoint,
  checkpointAs,
  applyStep,
  openAgentCopy,
  type AgentCopy,
  type Checkpoint,
  handEditedFiles,
  dropHeldRun,
  HeldRunError,
  landHeldRun,
  listHeldRuns,
  dropHeldEditStep,
  pruneHeldEditSteps,
  type CheckpointInput,
  promotionTarget,
  makeSelectionToken,
  MAX_EDIT_IMAGES,
  readPrototypeDoc,
  settlePrototypeDoc,
  validPromotionRoute,
  EditHistory,
  AssetError,
  assetImportHint,
  prepareAsset,
  type PreparedAsset,
  checkNewToken,
  TokenWriteError,
  type EditImage,
  DRAFTS_PATH,
  discoverRoutes,
  routeMatches,
  saysEverywhere,
  labelFromPath,
  isDraftName,
  screenDraftSlugs,
  askAsRun,
  getAgentFor,
  openRunContext,
  screenScope,
  screenSelectionSrc,
  reviewNote,
  reviewPlace,
  splitSelectionToken,
  isRuntimeSession,
  type ScreenScope,
  DEFAULT_MODEL,
  historyStep,
  isEditRunning,
  recordEdit,
  recordUnchangedEdit,
  recordSkippedRun,
  type HeldRunInfo,
  type Session,
  editRunEvents,
  runEdit,
  sessionPrimer,
  snapshot,
  type AgentAdapter,
  type CheckPassOptions,
  type EditErrorReason,
  type EditEvent,
  type EditJob,
  type EditSplit,
  nextStep,
  type Selection,
  type Snapshot,
  type BrowserStatus,
  type Screenshotter,
  resolveSelection,
  resolveSource,
} from "@inspa/core";
import {
  checkpointAlso,
  parseChatId,
  parseEditRequest,
  parseDrawnMarks,
  parseRequestImages,
  parseRoute,
  parseShotView,
  shotConditions,
  shotSelector,
  plannedRoute,
  shotUrl,
  type OpenTarget,
} from "./edit-routes/request.js";
import { BadRequest, editState, MAX_EDIT_BODY, readBody, sendJson } from "./edit-routes/shared.js";
import { failure } from "./scope-refusal.js";

// Moved in #957; re-exported so existing imports keep working.
export { BadRequest } from "./edit-routes/shared.js";
export {
  checkpointAlso,
  MAX_DRAWN_MARKS,
  parseDrawnMarks,
  parseEditRequest,
  parseRequestImages,
  parseRoute,
  parseShotView,
  shotConditions,
  shotSelector,
  shotUrl,
  type RequestImage,
  type ShotView,
} from "./edit-routes/request.js";
export { textStepPrompt } from "./edit-routes/text-edit.js";
export { propStepPrompt } from "./edit-routes/prop-edit.js";
export { insertStepPrompt, moveStepPrompt } from "./edit-routes/insert-move.js";

export interface EditApiOptions {
  /** Project root the agent edits (the app's folder). Must be inside a git work tree. */
  root: string;
  /** The agent, or a factory called per edit. Defaults to `getAgentFor(root, "edit")` (#524: `.inspa/settings.json` + env). */
  agent?: AgentAdapter | (() => AgentAdapter);
  /** Passed to `runEdit` (default 5 minutes). */
  timeoutMs?: number;
  /** Installs what package.json lists once a change to it landed (for tests; default `installPackages`). */
  install?: (root: string) => Promise<string | null>;
  /**
   * The design session (#204): each successful edit that changed files is recorded as a
   * `prompt` step. Best effort: when the session can't start (e.g. no commits yet), edits
   * still run.
   */
  session?: SessionState;
  /**
   * Chain-editing history (#207). Pass one to share it with the variants API, so a
   * continued option (#208) is an earlier step for follow-up prompts. Default: a new one.
   */
  history?: EditHistory;
  /**
   * Visual compare (#214): screenshot `url` (the running app) before and after each session
   * step. `screenshot` / `browserStatus` are for tests (default: the shared screenshot browser,
   * only once it is ready). Unset: no shots.
   */
  shots?: { url: string; screenshot?: Screenshotter; browserStatus?: () => BrowserStatus; timeoutMs?: number; warm?: StepShooter["warm"] };
  /** The app's own dev server (`shots.url` may be the proxy in front of it): where the Library's previews load parts from. */
  devUrl?: string;
  /**
   * The event socket's bus (#12): each edit's stream is published on it as `run.*` events (core `editRunEvents`),
   * after the edit route has dealt with each item (so a landed run's `step.added` comes before its `run.state`).
   * Unset: no run events.
   */
  events?: EventBus;
  /**
   * The check pass (#444, RN-11/RN-12): after the agent writes, look at the step (off-token values, contrast,
   * critics), send it back once with the findings, and land the second result marked if it still fails. The reply's
   * and the stream's `done` carry `check`; the run events carry `run.check` with the on-system score. Unset: off.
   * The CLI turns it on with `INSPA_CHECK_PASS=1` until the default flips (see #444).
   */
  checkPass?: CheckPassOptions | true;
  /** RN-6, RN-7: what runs ask the designer (`ask_designer`) and the merge cards; made from `root` and `events` when unset. */
  desk?: RunDesk;
  /** The chats, shared with the variants API so options are messages of a chat too. Default: this project's. */
  chats?: Thread;
}

export const NDJSON = "application/x-ndjson";

const STATUS: Record<EditErrorReason, number> = {
  "invalid-request": 400,
  busy: 409,
  timeout: 504,
  cancelled: 499,
  "context-failed": 500,
  "agent-failed": 500,
  "git-failed": 500,
};

/**
 * Warm agent (#1371): tell the edit agent that an edit in this project is likely (the designer
 * selected something, or just finished an edit), so an adapter that can keep its agent warm
 * starts it now and reuses it. The agent is primed with the project's shared components; that
 * list is only built when a new warm agent starts. Never throws: a bad agent setting is reported
 * by the edit itself.
 */
export function prepareEditAgent(opts: Pick<EditApiOptions, "root" | "agent">): void {
  try {
    const agent = typeof opts.agent === "function" ? opts.agent() : (opts.agent ?? getAgentFor(opts.root, "edit"));
    const prepare = (servers?: ExtraServer[]) =>
      agent.prepare?.({ cwd: opts.root, primer: () => sessionPrimer(opts.root), look: lookServer(opts.root), ...(servers ? { servers } : {}) });
    if (mcpServers().list().length)
      void mcpServers()
        .forRun()
        .then(prepare, () => undefined);
    else prepare();
  } catch {
    /* nothing to warm */
  }
}

/** The file a selection points at (#361), root-relative, from its `file:line:column` (a selection token's `#…` dropped). */
function selectionFile(root: string, src: string): string {
  const file = src
    .replace(/#.*$/s, "")
    .replace(/(:\d+){1,2}$/, "")
    .replace(/\\/g, "/");
  return isAbsolute(file) ? relative(root, file).replace(/\\/g, "/") : file.replace(/^\.\//, "");
}

/** The draft folder (`inspa/drafts/<name>/`) a selection's file is in (#361), or undefined for an app file. */
function selectionDraft(root: string, src: string): string | undefined {
  const m = /^([^/]+\/[^/]+)\/([^/]+)\/(.+)$/.exec(selectionFile(root, src));
  return m && m[1] === DRAFTS_PATH && isDraftName(m[2]) ? m[2] : undefined;
}

/**
 * The screen take a selection's file is (#361, #138): `<slug>/<L>.tsx` of a screen draft (no proposal
 * sidecar) whose take `L` is on disk, A or a more-takes letter. Undefined for any other file.
 */
function selectionScreenTake(root: string, src: string): { slug: string; take: string } | undefined {
  const slug = selectionDraft(root, src);
  const rel = selectionFile(root, src);
  const m = /\/([A-Z])\.tsx$/.exec(rel);
  if (!slug || !m || !screenDraftSlugs(root).includes(slug) || rel !== prototypeTakeFile(slug, m[1]!)) return undefined;
  return prototypeTakes(root, slug).includes(m[1]!) ? { slug, take: m[1]! } : undefined;
}

/**
 * #1582: how long an open run waits, once its plan is known, for the before shot of the planned screen before the agent
 * edits. The shot is on disk by then on a warm browser; a slower one is still kept if the files were untouched.
 */
export const OPEN_PLAN_SHOT_WAIT_MS = 3000;
/** Agents working in copies of one design at once: each is a program of its own. */
export const MAX_COPIES = 3;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref?.());

/** The pages a change is on: the one the designer was on (or the plan named), and every page whose own file it changed. */
export function changedPages(root: string, files: readonly string[], route: string | undefined, reached: readonly string[] = []): ChatPage[] {
  if (!files.length) return [];
  const at = route?.replace(/[?#].*$/, "");
  // Named by route, not by the route's label: that is whatever text a link to it has ("email settings" for `/`).
  const all: ChatPage[] = isStaticProject(root)
    ? staticPageRoutes(root)
        .routes.filter((r) => r.path === at || files.includes(r.file))
        .map((r) => ({ route: r.path, name: r.label }))
    : discoverRoutes(root)
        .routes.filter((r) => r.path === at || (r.page && files.includes(r.page.file)) || (reached.includes(r.path) && !(at && routeMatches(r.path, at))))
        .map((r) => ({ route: r.path, name: labelFromPath(r.path) }));
  return at && !all.some((r) => r.route === at) ? [{ route: at }, ...all] : all;
}

/** Creates the request handler for `/api/edit`, its cancel, `/api/prototypes` and the thread. Returns true when it handled the request. */
/**
 * An open run's context (#1133). With Plan first approved (#1308, OP-3), the approved plan's files are its plan: the
 * run asks for no new plan and edits only those files.
 */
async function openRunFor(root: string, target: OpenTarget, planFiles: string[] | undefined) {
  const comments = await openComments(root);
  const openRun = { ...openRunContext(root, target).openRun, ...(comments.length ? { comments } : {}) };
  return planFiles?.length ? { ...openRun, plan: { items: planFiles.map((file) => ({ file })) } } : openRun;
}

export function createEditApi(opts: EditApiOptions) {
  /** Busy flag, undo point and chain-editing history, shared with the routes in edit-routes/ (#957). */
  const st = editState(opts);
  const { history } = st;
  let current: EditJob | undefined;
  /** Agents working in the app's own files, from the first check to the recorded step. A copy lands between them. */
  let inPlace = 0;
  /** Agents working in a copy of the app, or having one made. */
  let inCopies = 0;
  /** The jobs going, parked ones too (a run waiting on a question lets another start): Stop reaches the newest. */
  const live = new Set<EditJob>();
  /** The chats of the project's designs (#256): every prompt edit is a message in one. */
  const thread = opts.chats ?? new Thread(opts.root);
  const chatsApi = createChatsApi(opts.root, thread, opts.session);
  const desk = opts.desk ?? new RunDesk(opts.root, opts.events, thread);
  /**
   * RN-10 cleanup (#443): failure cards live only in this daemon, so a held step left by an earlier one has no card
   * any more and no one can pick on it. Drop those now; the session never moved onto them, so no file changes.
   */
  void pruneHeldEditSteps(opts.root, (runId) => desk.hasFailure(runId)).catch(() => []);
  /** Cancels an edit that is still being set up (before `current` exists). */
  let setup: AbortController | undefined;
  /** #361 (#305, #138): queue the shot of take `take` of screen `slug`, for a run that finished (`done`) on a server that takes shots. */
  const shootTake = (slug: string, take: string, status: string | undefined) => {
    if (status === "done" && opts.shots?.url) queuePrototypeShot(opts.root, slug, opts.shots.url, opts.shots.screenshot, [take]);
  };

  const resolveAgent = (): AgentAdapter => (typeof opts.agent === "function" ? opts.agent() : (opts.agent ?? getAgentFor(opts.root, "edit"))); // #524: settings, read per edit

  /** Answers for a message to a chat that can't take it: no such chat, a damaged file, another design's. True when it did. */
  async function refusedChat(res: ServerResponse, chat: string | undefined): Promise<boolean> {
    if (!chat) return false;
    await opts.session?.ready();
    try {
      thread.assertIn(chat, opts.session?.current()?.id);
      return false;
    } catch (e) {
      if (!(e instanceof ChatError)) throw e;
      sendJson(res, CHAT_STATUS[e.reason], { ok: false, error: e.message, reason: e.reason });
      return true;
    }
  }

  /** What landed may ask for packages that aren't there yet; a failed install is said in the page's own error. */
  const addPackages = async (files: readonly string[]) => {
    if (!files.some((f) => /(^|\/)package\.json$/.test(f))) return;
    const why = await (opts.install ?? installPackages)(opts.root);
    if (why) console.warn(`inspa: the packages could not be installed. ${why}`);
  };

  /** `POST /api/edit`. */
  async function handleEdit(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const queuedAt = Date.now(); // #1372: the edit's time is counted from here
    const held: { copy?: AgentCopy } = {};
    let counted = false;
    try {
      let raw: string;
      let input: ReturnType<typeof parseEditRequest>;
      try {
        raw = await readBody(req, MAX_EDIT_BODY);
        input = parseEditRequest(raw);
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: (e as Error).message, reason: "invalid-request" });
      }
      if (input.background && !input.fromHeldStep && !selectionDraft(opts.root, input.selection.src)) {
        const session = await opts.session?.ensure().catch(() => undefined);
        if (session) {
          if (inCopies >= MAX_COPIES)
            return sendJson(res, 409, { ok: false, error: `${MAX_COPIES} agents are working already. This one starts when one is done.`, reason: "busy" });
          inCopies++;
          counted = true;
          held.copy = await copyOf(session);
        }
      }
      await edit(req, res, raw, held, queuedAt);
    } finally {
      await held.copy?.close();
      if (counted) inCopies--;
    }
  }

  /** A copy of the design as it is now, without what an agent in the app's own files has half written. */
  async function copyOf(session: Session): Promise<AgentCopy> {
    if (!inPlace && !st.busy && !isEditRunning(opts.root) && !opts.session?.isBusy()) {
      st.busy = true;
      try {
        if ((await handEditedFiles(session)).length) await checkpoint(session, { kind: "manual", summary: "Edits made outside Inspa" });
      } finally {
        st.busy = false;
      }
    }
    return openAgentCopy(opts.root, session.checkpoints[session.cur]!.sha);
  }

  /** Resolves once nothing changes the app's files. */
  async function whenFree(signal: AbortSignal): Promise<void> {
    while (inPlace || st.busy || isEditRunning(opts.root) || opts.session?.isBusy()) {
      signal.throwIfAborted();
      await new Promise((r) => setTimeout(r, 100));
    }
    signal.throwIfAborted();
  }

  /** Waits until nothing else changes the app's files, then holds them for `work`. */
  async function inTurn<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    await whenFree(signal);
    st.busy = true;
    try {
      return await work();
    } finally {
      st.busy = false;
    }
  }

  async function edit(req: IncomingMessage, res: ServerResponse, raw: string, held: { copy?: AgentCopy }, queuedAt: number): Promise<void> {
    let input: ReturnType<typeof parseEditRequest>;
    let agent: AgentAdapter;
    let images: EditImage[];
    let asset: PreparedAsset | undefined;
    let screenScoped: ScreenScope | undefined;
    const { copy } = held;
    /** The files the agent works on: the app's, or its copy's. */
    const root = copy?.root ?? opts.root;
    try {
      input = parseEditRequest(raw);
      if (input.review) {
        const place = reviewPlace(root, input.review);
        // Where the comment is says what it is about: the run starts there, and changes it wherever it is used.
        if (place) {
          const { target: _open, screen: _screen, ...rest } = input;
          input = { ...rest, selection: { src: screenSelectionSrc(root, { page: place }) }, reach: rest.reach ?? "all" };
        }
      }
      // Open run (#1133): nothing selected; the run is anchored on the app's entry (runJob gives it the screens). The
      // anchor is a selection token the server makes itself, as a screen run's is (#1387), so a zero-config app takes it.
      if (input.target) {
        const anchor = openRunContext(root, input.target).anchor;
        if (!anchor) throw new BadRequest("Couldn't find where this app starts, so there is nothing to search from. Select what to change first.");
        const [, file = anchor, line = "1"] = /^(.+):(\d+)$/.exec(anchor) ?? [];
        input = { ...input, selection: { src: screenSelectionSrc(root, { page: { file, line: Number(line) } }) } };
      }
      // Screen run (#1138, SR-2): resolved here from route discovery, never from the client's file list. A screen target
      // (no selection, or the route's declaration) is anchored on the page that draws it; an element keeps its own src.
      if (input.screen && !input.target) {
        screenScoped = screenScope(root, input.screen);
        const src = input.selection.src.trim();
        // `src/App.tsx:18`, `src/App.tsx:18:9` and its token all name the route's declaration (today's frame target).
        const at = /^(.+?):(\d+)/.exec(src.split("#")[0]!);
        // #1894: discovery knows the page, so the run is anchored on it. The editor's anchor is kept only when it is an
        // element the frame drew in that page and can be proved (a token, or a build-plugin session); a shell or
        // component file (the frame's first element), the page's bare `file:line` or a plain location in a runtime
        // session (refused `no-token`) is replaced by the page's own token, which the server makes.
        const keep =
          !!screenScoped &&
          !!at &&
          at[1] === screenScoped.page.file &&
          Number(at[2]) !== screenScoped.page.line &&
          (!!splitSelectionToken(src) || !isRuntimeSession(root));
        if (screenScoped && (!src || !keep)) input = { ...input, selection: { src: screenSelectionSrc(root, screenScoped) } };
        else if (!src) throw new BadRequest(`Couldn't tell which file draws ${input.screen.route}. Select what to change on it first.`);
      }
      // The selection is held to the files before anything starts (#1422): the agent is told where
      // the element is, so a location that is out of date must not reach it.
      resolveSelection(root, input.selection);
      // Asset drop (#296): check the file and pick its name now, so a bad one never starts a job.
      if (input.asset) {
        try {
          asset = prepareAsset(root, input.asset);
        } catch (e) {
          throw e instanceof AssetError ? new BadRequest(e.message) : e;
        }
      }
      // Reference images (#269): a `ref` is an earlier thread entry's image, sent again.
      images = (input.images ?? []).map((img) => {
        if (!("ref" in img)) return img;
        const found = thread.image(img.ref);
        if (!found) throw new BadRequest("A reference image from that earlier prompt is no longer available; attach it again");
        return found;
      });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: (e as Error).message, reason: "invalid-request" });
    }
    if (await refusedChat(res, input.chat)) return;
    // Make token (#409): refuse a duplicate name or a missing tokens file before a job starts.
    if (input.token) {
      try {
        checkNewToken(opts.root, input.token);
      } catch (e) {
        if (e instanceof TokenWriteError) return sendJson(res, 422, { ok: false, error: e.message, reason: "token-refused" });
        throw e;
      }
    }
    if (!copy && (st.busy || isEditRunning(opts.root) || opts.session?.isBusy())) {
      // RN-7: one edit per project at a time (the landing check, undo point and chain history are per project; lifting that
      // is not safe yet). A run waiting on a question lets another start (see `ask` in core's runEdit); a second run on an
      // element a run that is working holds is refused as a clash, naming the holder, so it is not mistaken for plain busy.
      const holder = desk.holder(input.selection.src);
      return sendJson(res, 409, {
        ok: false,
        error: holder
          ? "Another run is changing this element right now. Ask again when it lands."
          : "Another edit is still running. Wait for it to finish or cancel it.",
        reason: holder ? "clash" : "busy",
        ...(holder ? { holder } : {}),
      });
    }
    try {
      agent = resolveAgent();
    } catch (e) {
      return sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "agent-failed" }));
    }
    // RN-10 `fix`: only after the designer picked fix on that run's failure card, and once (taken after the busy check,
    // so a busy answer does not use the pick up).
    let fix: { runId: string; error?: string } | undefined;
    if (input.fromHeldStep) {
      const picked = desk.takeFix(input.fromHeldStep);
      if (!picked)
        return sendJson(res, 409, {
          ok: false,
          error: "Pick fix on that run's failure card first: only then does an edit start from its held step.",
          reason: "not-fixed",
        });
      fix = { runId: input.fromHeldStep, ...picked };
    }

    // Snapshot the tree first so this edit can be undone. A new edit replaces the
    // previous undo point. If the snapshot fails (e.g. not a git repo), the edit
    // still runs (runEdit reports its own git errors); it just isn't undoable.
    const controller = new AbortController();
    if (!copy) {
      st.lastEdit = undefined;
      st.busy = true;
      inPlace++;
      setup = controller;
    }
    // Start the session before the first edit, so its checkpoint 0 is the tree before it.
    // Hand edits since the last step become their own step, so this edit's step (and its
    // undo) holds only what the agent changed.
    const session = await opts.session?.ensure().catch(() => undefined);
    let entry: ReturnType<typeof thread.start> | undefined;
    /** RN-10 `fix`: what stopped this edit before its stream ended the fix, for the card that comes back. */
    let stopped: string | undefined;
    try {
      entry = thread.start({
        prompt: input.prompt,
        selection: input.selection,
        kind: selectionDraft(opts.root, input.selection.src) ? "prototype" : "app",
        ...(session ? { session: session.id } : {}),
        ...(input.chat ? { chat: input.chat } : {}),
        ...(input.route ? { route: input.route } : {}),
        ...(input.marks ? { marks: input.marks } : {}),
        ...(input.review ? { review: input.review } : {}),
        ...(input.fresh ? { fresh: true } : {}),
        ...(input.replaces ? { replaces: input.replaces } : {}),
        ...(images.length ? { images } : {}),
      });
      const { asset: _upload, fromHeldStep: _held, leash: asked, ...rest } = input;
      // Someone else's words are behind it: a package they get in waits for a yes.
      const leash = input.review ? { ...asked, approval: { ...asked?.approval, newDependencies: true } } : asked;
      const as = {};
      const landed = await runJob(
        req,
        res,
        {
          ...rest,
          images,
          ...(asset ? { asset } : {}),
          ...(fix ? { fix } : {}),
          ...(screenScoped ? { screenScope: screenScoped } : {}),
          ...(leash ? { leash } : {}),
          ...as,
        },
        agent,
        controller,
        session,
        entry.id,
        queuedAt,
        held,
      );
      // #361 (#305): an edit to a screen's take (A, or a more-takes letter #138) refreshes that take's shot, once the run's files are on disk.
      const screen = selectionScreenTake(opts.root, input.selection.src);
      if (screen && landed) shootTake(screen.slug, screen.take, thread.get(entry.id)?.status);
    } catch (e) {
      stopped = e instanceof Error && e.message ? e.message : "The edit stopped unexpectedly";
      throw e;
    } finally {
      if (!copy) inPlace--;
      if (entry && thread.get(entry.id)?.status === "running") {
        thread.finish(entry.id, { type: "error", message: "The edit stopped unexpectedly", reason: "agent-failed" });
      }
      // RN-10 `fix`: an edit from a held step that threw before its stream ended the fix (setup failed) brings the
      // failure card back, so it is not left parked with no pick possible. Nothing happens if the stream ended it.
      if (fix) desk.fixStopped(fix.runId, stopped ?? "The fix stopped before it started");
    }
  }

  /** New screen (#436): `POST /api/prototypes { prompt, name?, sketch? }`, see prototypes.ts. */
  async function handleNewPrototype(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const queuedAt = Date.now();
    let description: string;
    let name: string;
    /** Build from a sketch (H3): its picture (checked as a reference image) and its numbered boxes. */
    let sketch: { image: EditImage; blocks: PrototypeSketch["blocks"] } | undefined;
    /** More takes (#138): `slug` names the screen draft that gets one more take (the next letter) from this ask. */
    let moreOf: string | undefined;
    /** Keep changing: the prototype the message is about. */
    let change: string | undefined;
    let over: string | undefined;
    let chat: string | undefined;
    /** What was attached to the message, and drawn over the pages. */
    let attached: EditImage[];
    let marks: ReturnType<typeof parseDrawnMarks>;
    try {
      const raw = JSON.parse(await readBody(req, MAX_EDIT_BODY)) as Record<string, unknown>;
      if (!raw || typeof raw !== "object") throw new BadRequest("Body must be a JSON object");
      if (raw.slug !== undefined) {
        if (typeof raw.slug !== "string") throw new BadRequest("slug must be the screen draft's name");
        moreOf = raw.slug;
      }
      if (raw.change !== undefined) {
        if (typeof raw.change !== "string" || !listPrototypes(opts.root).some((p) => p.slug === raw.change))
          throw new BadRequest("That prototype isn't here any more");
        change = raw.change;
      }
      if (typeof raw.over === "string" && validPromotionRoute(raw.over)) over = raw.over;
      chat = parseChatId(raw.chat);
      if (typeof raw.prompt !== "string" || !raw.prompt.trim()) throw new BadRequest("Describe the screen (prompt is required)");
      description = raw.prompt;
      name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, MAX_PROTOTYPE_NAME) : nameFromPrompt(description);
      attached = parseRequestImages(raw.images).filter((i): i is EditImage => !("ref" in i));
      marks = parseDrawnMarks(raw.marks);
      if (raw.sketch !== undefined) {
        const s = (raw.sketch && typeof raw.sketch === "object" ? raw.sketch : {}) as Record<string, unknown>;
        if ("ref" in s) throw new BadRequest("sketch must carry its image's bytes");
        let img;
        try {
          [img] = parseRequestImages([{ mediaType: s.mediaType, data: s.data, ...(typeof s.name === "string" ? { name: s.name } : {}) }]);
        } catch (e) {
          throw new BadRequest((e as Error).message.replace(/^images\[0\]/, "sketch"));
        }
        sketch = { image: img as EditImage, blocks: parseSketchBlocks(s.blocks) };
      }
    } catch (e) {
      const error = e instanceof BadRequest ? e.message : "Body must be JSON: { prompt, name?, sketch? }";
      return sendJson(res, 400, { ok: false, error, reason: "invalid-request" });
    }
    if (await refusedChat(res, chat)) return;
    if (st.busy || isEditRunning(opts.root) || opts.session?.isBusy()) {
      return sendJson(res, 409, { ok: false, error: "Another edit is still running. Wait for it to finish or cancel it.", reason: "busy" });
    }
    let agent: AgentAdapter;
    try {
      agent = resolveAgent();
    } catch (e) {
      return sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "agent-failed" }));
    }
    // One take by default (a new screen's A); with `slug`, the next take of that draft, or a plain refusal past Z (#138).
    const target = change !== undefined ? changeTarget(opts.root, change) : prototypeTarget(opts.root, name, moreOf);
    if (!("slug" in target)) return sendJson(res, target.reason === "invalid-request" ? 400 : 422, target);
    const { slug, file, take } = target;
    const seed = prototypeSeed(name);
    // The server's own place in a file it wrote or read, so it proves it itself (a runtime session takes no other).
    const selection: Selection = {
      src: change !== undefined ? screenSelectionSrc(opts.root, { page: { file, line: 1 } }) : makeSelectionToken(seed.src(file), seed.content, 6, 5)!,
      component: "Prototype",
    };
    const before = change !== undefined || moreOf !== undefined ? readPrototypeDoc(opts.root, slug) : null;
    // The sketch is kept beside the job (git-ignored), so it can be looked at again after the run.
    let kept: PrototypeSketch | undefined;
    if (sketch) {
      const at = sketchFile(slug, sketch.image.mediaType, take);
      try {
        await mkdir(dirname(joinPath(opts.root, at)), { recursive: true });
        await writeFile(joinPath(opts.root, at), Buffer.from(sketch.image.data, "base64"));
        kept = { file: at, blocks: sketch.blocks };
      } catch {
        kept = undefined; // not kept on disk: the agent still gets the picture itself
      }
    }
    const sketchInfo = sketch ? (kept ?? { file: "(not saved)", blocks: sketch.blocks }) : undefined;
    const prompt =
      change !== undefined
        ? prototypeChangePrompt(slug, description, before)
        : moreOf === undefined
          ? prototypePrompt(file, description, sketchInfo, draftPromptLibrary(opts.root), { slug, over })
          : prototypeTakePrompt(file, description, take, target.others, sketchInfo, draftPromptLibrary(opts.root));
    const route = target.route;
    st.lastEdit = undefined;
    st.busy = true;
    const controller = new AbortController();
    setup = controller;
    const session = await opts.session?.ensure().catch(() => undefined);
    const images = [...(sketch ? [sketch.image] : []), ...attached].slice(0, MAX_EDIT_IMAGES);
    const entry = thread.start({
      prompt:
        change !== undefined
          ? description.trim()
          : moreOf === undefined
            ? `New screen: ${description.trim()}`
            : `Take ${take} of ${slug}: ${description.trim()}`,
      selection,
      kind: "prototype",
      ...(session ? { session: session.id } : {}),
      ...(chat ? { chat } : {}),
      ...(images.length ? { images } : {}),
    });
    // #564: what was asked, for the draft's intent.md.
    const ask: PrototypeAsk = { prompt: description, ...(agent.name ? { agent: agent.name } : {}), ...(kept ? { sketch: kept.file } : {}), takes: [take] };
    inPlace++;
    try {
      const landed = await runJob(
        req,
        res,
        {
          selection,
          prompt,
          route,
          images,
          ...(marks.length ? { marks } : {}),
          ...(chat ? { chat } : {}),
          ...(change === undefined ? { seed: { path: file, content: seed.content } } : {}),
          prototype: { slug, file, route },
          ask: { ...ask, doc: { title: name, over, before } },
        },
        agent,
        controller,
        session,
        entry.id,
        queuedAt,
      );
      // #361 (#305): the take's shot (A, or this more-takes letter #138), for a finished run on a server that
      // takes shots. Returns at once and never throws. A run whose files landed already wrote its intent.md
      // into its step (see `remember`); any other run (failed, stopped, held for approval #142) records it
      // here when its folder exists (#564), and queues no shot.
      if (landed) shootTake(slug, take, thread.get(entry.id)?.status);
      else afterPrototypeRun(opts.root, slug, "held", opts.shots, ask);
    } finally {
      inPlace--;
      if (thread.get(entry.id)?.status === "running") {
        thread.finish(entry.id, { type: "error", message: "The edit stopped unexpectedly", reason: "agent-failed" });
      }
    }
  }

  async function runJob(
    req: IncomingMessage,
    res: ServerResponse,
    input: Omit<ReturnType<typeof parseEditRequest>, "images" | "asset"> & {
      images: EditImage[];
      asset?: PreparedAsset;
      /** New screen (#436): the placeholder page to create, and what to tell the client about it. */
      seed?: { path: string; content: string };
      prototype?: PrototypeInfo;
      /** #564: the new screen's ask, written to its intent.md before its step is recorded. */
      ask?: PrototypeAsk & { doc: { title: string; over?: string; before: PrototypeDoc | null } };
      /** RN-10 `fix` (#443): start from this failed run's held step (the desk had a fix pick for it). */
      fix?: { runId: string; error?: string };
      /** Screen run (#1138): the screen the prompt is aimed at, as `screenScope` resolved it. */
      screenScope?: ScreenScope;
    },
    agent: AgentAdapter,
    controller: AbortController,
    session: Awaited<ReturnType<SessionState["ensure"]>> | undefined,
    threadId: string,
    queuedAt: number,
    /** The agent's own copy of the app: it works there, and the change lands in the app's files when it is done. */
    own: { copy?: AgentCopy } = {},
  ): Promise<boolean> {
    const copied = !!own.copy;
    const root = own.copy?.root ?? opts.root;
    let tracked: ReturnType<typeof st.timings.begin> = copied ? { queuedAt } : st.timings.begin(queuedAt); // #1372: wait for this edit's hot reload
    let snap: Snapshot | undefined;
    if (session && !copied) {
      try {
        if ((await handEditedFiles(session)).length) {
          await checkpoint(session, { kind: "manual", summary: "Edits made outside Inspa" });
        }
      } catch {
        /* best effort: the edit still runs */
      }
    }
    // Before / after (#214, #1369): the shots of the step this edit will make. The before shot starts
    // now and the edit does not wait for it: it is kept only if the files were still untouched when it
    // was on disk. The after shot is taken once the step exists (see `remember`).
    let shotStep = session ? nextStep(session) : undefined;
    let shotFrom = session?.cur;
    // Open run (#1133): its context once, for the agent and for finding the screen its plan changes (#1582).
    const servers = await mcpServers().forRun();
    const openRun = input.target ? await openRunFor(root, input.target, input.planFiles) : undefined;
    /**
     * The route the step records and is shot at: the page the designer was on; for an open run, the screen its plan
     * changes (#1582), known once the plan is (`onOpenPlan` below), so History opens the change on that screen.
     */
    let stepRoute = input.route;
    const startShots = (route: string | undefined) => {
      if (!session || !opts.shots) return undefined;
      const conditions = shotConditions(input.view, route);
      return startStepShots({
        session,
        step: shotStep!,
        url: shotUrl(opts.shots.url, route),
        selector: shotSelector(input.selection),
        ...(conditions ? { conditions } : {}),
        ...(session.checkpoints[session.cur] ? { baseSha: session.checkpoints[session.cur]!.sha } : {}),
        // Nothing can have changed before the agent was started; after that, ask git.
        dirty: async () => agentStarted && (session.cur !== shotFrom || (await handEditedFiles(session)).length > 0),
        ...(opts.shots.screenshot ? { screenshot: opts.shots.screenshot } : {}),
        ...(opts.shots.browserStatus ? { browserStatus: opts.shots.browserStatus } : {}),
        ...(opts.shots.timeoutMs !== undefined ? { timeoutMs: opts.shots.timeoutMs } : {}),
      });
    };
    // An open run's before shot waits for its plan (#1582): until then nothing says which screen it changes.
    let shotRun = openRun || copied ? undefined : startShots(stepRoute);
    /** Set once the step's after shot has been asked for; an edit that made no step drops its before shot. */
    let shotsKept = false;
    let agentStarted = false;
    if (!copied) {
      try {
        snap = await snapshot(opts.root);
      } catch {
        snap = undefined;
      } finally {
        st.busy = false;
        setup = undefined;
      }
    }

    if (input.fresh) history.clear();
    // A message in a chat follows that chat's earlier ones; a request that names no chat, this server run's edits.
    const chatId = thread.get(threadId)!.chat;
    const { history: steps, followsRun } = input.chat ? await thread.context(threadId, session) : { history: history.forAgent(), followsRun: undefined };
    const started = Date.now(); // #524: the step's elapsed time, shown in History
    agentStarted = true;
    /** #1595: set when someone else saved files while the agent ran; their change is recorded as its own step. */
    let split: EditSplit | undefined;
    // RN-11: the check pass, with the page the run was made on rendered when a screenshot browser is ready.
    // RN-11 › Render: at the run's own frame size, in its state and its other states on the canvas, and at every other
    // size the canvas shows this route in. A pinned state (FR-10) is rendered by replaying its recipe from the workspace.
    const vs = input.viewStates;
    const pins = opts.checkPass && opts.shots?.url && vs ? await pinnedRecipes(opts.root, [vs.state ?? "", ...(vs.states ?? [])]) : undefined;
    const render =
      // The app that runs doesn't show a copy.
      !copied && opts.checkPass && opts.shots?.url
        ? pageRenderer(
            opts.root,
            shotUrl(opts.shots.url, input.route),
            input.route ?? "Page",
            checkViews(input.view, input.route, st.canvasFrames?.(), { ...vs, ...(pins?.size ? { pins } : {}) }),
            // RN-11 › Look, a layout shift outside the selection: a baseline of the run's own frame, taken now while the
            // agent starts, kept only if git shows no change once it is done (as the before shot, #1369).
            session
              ? {
                  baseline: {
                    selectors: [input.selection, ...(input.selection.also ?? [])].map((s) => shotSelector(s)),
                    dirty: async () => session.cur !== shotFrom || (await handEditedFiles(session).catch(() => ["?"])).length > 0,
                  },
                }
              : {},
          )
        : undefined;
    const checkPass: CheckPassOptions | undefined = opts.checkPass
      ? { ...(opts.checkPass === true ? {} : opts.checkPass), ...(render && !(opts.checkPass !== true && opts.checkPass.render) ? { render } : {}) }
      : undefined;
    // Ask first (#142): what the session step records if the run is held and then approved. An open run's planned
    // route is set on it once the plan is known (#1582); core reads it when the run is held, after the plan.
    // A shared part changed from one page or element waits for "Only here, or everywhere?". A component picked as a whole,
    // and words that say everywhere, have the answer in them.
    const said = input.reach ?? (input.selection.scope === "component" || saysEverywhere(input.prompt) ? "all" : undefined);
    const reachFor = (route: string | undefined) => {
      const element = !input.target && !input.screenScope;
      return (route || element) && !input.prototype ? { ...(said ? { said } : {}), ...(route ? { route } : {}), element } : undefined;
    };
    const reach = reachFor(input.route);
    const askFirstOpts: NonNullable<Parameters<typeof runEdit>[0]["askFirst"]> = { ...(reach ? { reach } : {}) };
    const askFirstStep: Record<string, unknown> = {
      kind: "prompt",
      prompt: input.prompt,
      src: input.selection.src,
      ...(input.selection.component ? { component: input.selection.component } : {}),
      ...(input.selection.also?.length ? { also: checkpointAlso(input.selection.also) } : {}),
      ...(input.selection.count ? { count: input.selection.count } : {}),
      ...(input.route ? { route: input.route } : {}),
      ...(input.review ? { review: input.review.id } : {}),
      model: agent.model ?? DEFAULT_MODEL,
    };
    /**
     * #361 (#392): the draft import check once the run's files are written, before `done` or the 200 goes
     * out: a new screen's take, or the draft folder an edit's selection is in. Clean: no key, no extra text.
     */
    let draftImports: DraftImportWarning | undefined;
    /** What the session records for the change. */
    const stepOf = (last: Extract<EditEvent, { type: "done" }>): CheckpointInput => ({
      kind: "prompt",
      prompt: saidWords(input.prompt),
      src: input.selection.src,
      ...(input.selection.component ? { component: input.selection.component } : {}),
      ...(input.selection.also?.length ? { also: checkpointAlso(input.selection.also) } : {}),
      ...(input.selection.count ? { count: input.selection.count } : {}),
      ...(draftImports
        ? { summary: last.summary ? `${last.summary}. ${draftImports.sentence}` : draftImports.sentence }
        : last.summary
          ? { summary: last.summary }
          : {}),
      ...(stepRoute ? { route: stepRoute } : {}),
      ...(input.review ? { review: input.review.id } : {}),
      model: agent.model ?? DEFAULT_MODEL,
      // #141: the adapter that ran; the session adds the person.
      author: last.author ?? { agent: agent.name },
      elapsedMs: Date.now() - started,
      ...(last.usage ? { usage: last.usage } : {}),
      ...(last.timing ? { timing: last.timing } : {}),
      // #239: the change touches logic; the hand-off flags the step "Behaviour change".
      ...(last.behaviourChange ? { behaviourChange: last.behaviourChange } : {}),
      // #444: the check pass's look at the step (and the on-system score), for History.
      ...(last.check ? { check: last.check } : {}),
      // #879: the run the step belongs to: History shows a run's steps as one turn.
      runId: job.id,
    });
    const start = (root: string, selection: Selection, note?: string, id?: string) =>
      runEdit({
        root,
        ...(id ? { id } : {}),
        selection,
        prompt: [input.prompt, input.review && reviewNote(input.review), note].filter(Boolean).join("\n\n"),
        agent,
        ...(openRun
          ? {
              openRun,
              // #1582: the plan names the screen: the step records its route, and the before shot is taken there now,
              // while the plan step has changed nothing (waited for, at most OPEN_PLAN_SHOT_WAIT_MS).
              onOpenPlan: async (plan: { items: ReadonlyArray<{ file: string; screen?: string }> }) => {
                stepRoute = plannedRoute(plan, openRun.screens, input.target?.focus) ?? input.route;
                if (stepRoute) askFirstStep.route = stepRoute;
                const planned = new Set(plan.items.flatMap((i) => (i.screen ? [i.screen] : [])));
                const at = planned.size > 1 || planned.has("*") ? undefined : reachFor(stepRoute);
                if (at) askFirstOpts.reach = at;
                else delete askFirstOpts.reach;
                if (copied) return;
                shotRun = startShots(stepRoute);
                if (shotRun) await Promise.race([shotRun.before, sleep(OPEN_PLAN_SHOT_WAIT_MS)]);
              },
            }
          : {}),
        ...(input.screenScope ? { screen: input.screenScope } : {}),
        ...(steps.length ? { history: steps } : {}),
        ...(followsRun ? { followsRun } : {}),
        ...(input.chat ? { chat: input.chat } : {}),
        ...(input.images.length ? { images: input.images } : {}),
        ...(input.token ? { token: input.token } : {}),
        ...(input.marks?.length ? { marks: input.marks } : {}),
        ...(input.plan ? { plan: input.plan } : {}),
        ...(input.oneFix ? { oneFix: true } : {}),
        // One run for elements in several files: a run per file could not make what they share, and failed there.
        parallel: 1,
        ...(input.leash ? { leash: input.leash } : {}),
        ...(input.asset
          ? {
              asset: {
                path: input.asset.path,
                bytes: input.asset.bytes,
                importHint: assetImportHint(input.asset.path, resolveSource(root, selection.src).file),
              },
            }
          : {}),
        ...(input.seed ? { seed: input.seed } : {}),
        ...(input.fix ? { fromHeldStep: input.fix } : {}),
        queuedAt,
        onSplit: (x) => (split = x),
        ...(checkPass ? { checkPass } : {}),
        // Ask first (#142): what the session step records if the run is held and then approved.
        askFirst: Object.assign(askFirstOpts, { step: askFirstStep }),
        // RN-6: the agent's ask_designer; the run waits on the designer's answer (and may clash, RN-7).
        ask: (q) => desk.ask(job.id, q),
        ...(copied ? {} : { look: lookServer(opts.root) }),
        ...(servers.length ? { servers } : {}),
        signal: controller.signal, // a cancel during setup cancels the job at once
        ...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
      });
    /** The step a change made in a copy landed as. */
    let step: Checkpoint | undefined;
    const job: EditJob =
      copied && session
        ? editInCopy({
            own: own as { copy: AgentCopy },
            selection: input.selection,
            start,
            again: () => copyOf(session),
            waits: () => inPlace > 0 || isEditRunning(opts.root),
            land: async (last, patch, signal) => {
              // The page is shot before anything is held, so a change you make meanwhile isn't refused; one that lands
              // first takes this step's number, and then there is no before shot.
              await whenFree(signal);
              shotStep = nextStep(session);
              shotFrom = session.cur;
              shotRun = startShots(stepRoute);
              if (shotRun) await Promise.race([shotRun.before, sleep(OPEN_PLAN_SHOT_WAIT_MS)]);
              await inTurn(signal, async () => {
                if (opts.session?.current()?.id !== session.id) throw new Error("Another design was opened while this was being made, so it wasn't added.");
                tracked = st.timings.begin(queuedAt);
                st.timings.wrote(tracked);
                step = await applyStep(session, patch, stepOf(last));
                st.lastEdit = undefined;
              }).catch((e: unknown) => {
                void shotRun?.abandon();
                shotRun = undefined;
                throw e;
              });
            },
          })
        : start(opts.root, input.selection);
    current = job;
    live.add(job);
    thread.run(threadId, job.id);
    const held = desk.begin(job.id, input.selection.src, (reason) => job.cancel(reason), copied);
    void job.result.finally(() => {
      if (current === job) current = undefined;
      live.delete(job);
      held.end();
    });
    // No step came of it (an error, a cancel, no file changed): its before shot goes too.
    const dropUnusedShots = () => {
      if (shotRun && !shotsKept) void shotRun.abandon();
    };
    /** False for a run held for approval (#142), whose files are not in the tree yet. */
    let landed = false;
    let landedStep: number | undefined;
    // Called before the client sees `done`, so Undo works as soon as it is shown.
    const remember = async (last: EditEvent) => {
      if (last.type === "done" && !last.needsApproval) {
        landed = true;
        await addPackages(last.files);
        // #564: the intent record is part of the new screen's step, so Undo of the create takes it too.
        if (input.prototype && input.ask) {
          reloadTailwind(opts.root);
          recordPrototypeAsk(opts.root, input.prototype.slug, input.ask);
          settlePrototypeDoc(
            opts.root,
            input.prototype.slug,
            { title: input.ask.doc.title, over: input.ask.doc.over, chat: thread.get(threadId)?.chat },
            input.ask.doc.before,
          );
        }
        const draft = input.prototype ? undefined : selectionDraft(opts.root, input.selection.src);
        draftImports = input.prototype
          ? prototypeImportWarning(opts.root, input.prototype.slug, "done")
          : draft
            ? draftImportWarning(opts.root, draft)
            : undefined;
      }
      const line = progressLine(last as Parameters<typeof progressLine>[0]);
      if (line) thread.progress(threadId, line);
      if (last.type === "agent-output") thread.step(threadId, last.event);
      // #1372: a hot reload seen from the first write on belongs to this edit.
      if (!copied && last.type === "agent-output" && last.event.type === "file-changed") {
        st.timings.wrote(tracked);
        // The event can come just before the file is written; the check pass looks at the page after it.
        if (input.prototype) setTimeout(reloadTailwind, 1000, opts.root);
      }
      // RN-10: a step held back has a failure card; the designer picks on it with runs.resolve.
      // A card pushed out by newer ones can't be picked on any more: its held step goes (RN-10 cleanup).
      if (last.type === "error" && last.failure)
        for (const gone of desk.failed(job.id, last.failure.choices, last.failure.error.message, last.failure))
          void dropHeldEditStep(opts.root, gone).catch(() => false);
      // RN-10 `fix`: a run from a held step that landed (or was held for approval, or held back again as its own step)
      // takes the place of that held step, so it goes. One that stopped with nothing held (refused, cancelled) leaves
      // it: the fix pick stands for the next try, and its failure card comes back for undo-step or retry.
      if (input.fix && (last.type === "done" || last.type === "error")) {
        if (last.type === "done" || last.failure) {
          desk.fixDone(input.fix.runId);
          void dropHeldEditStep(opts.root, input.fix.runId).catch(() => false);
        } else desk.keepFix(input.fix.runId, last.message);
      }
      if (last.type === "done" || last.type === "error") {
        thread.finish(threadId, last, last.type === "done" ? changedPages(opts.root, last.files, stepRoute, last.pages) : undefined);
        // #1371: the designer is likely to send another edit: keep (or get) an agent warm for it.
        prepareEditAgent(opts);
      }
      // #1701: the agent ran and changed no file. There is no step to hold its timing, so the session notes it:
      // `inspa doctor --timings` lists it too.
      if (last.type === "done" && last.files.length === 0 && session && last.timing) {
        await recordUnchangedEdit(session, {
          prompt: input.prompt,
          ...(last.summary ? { summary: last.summary } : {}),
          timing: { ...last.timing, doneMs: Math.max(0, Date.now() - queuedAt) },
        }).catch(() => undefined);
      }
      if (last.type !== "done" || last.files.length === 0) return;
      // Ask first (#142): held for approval, so no step yet (approve records it). Someone else's save is still its own step.
      if (last.needsApproval) {
        if (session && split) await checkpointAs(session, { kind: "manual", summary: "Edits made outside Inspa" }, split.before).catch(() => undefined);
        return;
      }
      history.add(
        historyStep({
          prompt: input.prompt,
          src: input.selection.src,
          ...(input.selection.component ? { component: input.selection.component } : {}),
          files: last.files,
          summary: last.summary,
          ...(last.diffs ? { diffs: last.diffs } : {}),
        }),
      );
      if (session) {
        const outside = split;
        // #1595: first the files as they were without the agent's change (the other person's save), so this
        // edit's step, and its Undo, hold only what the agent changed.
        if (outside) await checkpointAs(session, { kind: "manual", summary: "Edits made outside Inspa" }, outside.before).catch(() => undefined);
        const record = (input: Parameters<typeof checkpoint>[1]) =>
          outside?.after.size ? checkpointAs(session, input, outside.after).then((cp) => cp ?? checkpoint(session, input)) : checkpoint(session, input);
        await (step ? Promise.resolve(step) : record(stepOf(last))).then(
          async (cp) => {
            landedStep = session.checkpoints.findIndex((c) => c.at === cp.at);
            thread.setStep(threadId, cp.at);
            // #1372: the step exists, so Inspa's own part is over (and a reload seen meanwhile is its reload).
            if (last.files.length) st.timings.wrote(tracked);
            await st.timings.recorded(tracked, session, cp.at);
            if (shotRun && session.cur === shotStep) {
              shotsKept = true;
              opts.session?.track(shotRun.after(cp.sha), shotStep);
            }
          },
          () => undefined,
        );
      }
      // Without a session there is one Undo, back to before the edit: not offered when that would take someone else's save with it.
      if (!snap || split) return;
      try {
        st.lastEdit = await recordEdit(snap);
      } catch {
        st.lastEdit = undefined;
      }
    };

    // #12: the run on the event socket. A run event the bus refuses is a daemon bug, but it never fails the edit.
    const toRunEvents = opts.events
      ? editRunEvents({
          ...(input.plan?.steps.length ? { plan: input.plan.steps } : {}),
        })
      : undefined;
    const publishRun = (event: EditEvent) => {
      if (!opts.events || !toRunEvents) return;
      try {
        // core's EditEvent is the stream item protocol describes; its context types just lack zod's index signatures.
        for (const e of toRunEvents(event as EditStreamItem, new Date().toISOString())) opts.events.publish({ ...e, chatId });
      } catch (e) {
        console.error("inspa: a run event was not sent:", e instanceof Error ? e.message : e);
      }
    };

    if ((req.headers.accept ?? "").includes(NDJSON)) {
      res.writeHead(200, { "content-type": `${NDJSON}; charset=utf-8`, "cache-control": "no-store" });
      // A closed connection (the UI reloaded, #266) does not cancel the job: it keeps running,
      // the thread keeps its progress, and the reloaded UI follows it from there. Stop is
      // POST /api/edit/cancel.
      let gone = false;
      res.on("close", () => (gone = true));
      res.on("error", () => (gone = true));
      const send = (o: unknown) => {
        if (!gone && !res.destroyed) res.write(JSON.stringify(o) + "\n");
      };
      send({ type: "thread", id: threadId, chat: chatId });
      const unlisten = held.listen((item: DeskItem) => send(item));
      res.on("close", unlisten);
      if (input.prototype) send({ type: "prototype", ...input.prototype });
      for await (const event of job) {
        await remember(event);
        publishRun(event);
        send(
          event.type === "done"
            ? { ...event, ...(landedStep !== undefined ? { step: landedStep } : {}), history: steps.length, ...(draftImports ? { draftImports } : {}) }
            : event,
        );
      }
      dropUnusedShots();
      if (!gone && !res.destroyed) res.end();
      return landed;
    }

    // Read the events here too, so the thread (#256) gets the progress lines.
    for await (const event of job) {
      await remember(event);
      publishRun(event);
    }
    const last = await job.result;
    dropUnusedShots();
    if (last.type === "done") {
      sendJson(res, 200, {
        ok: true,
        jobId: last.jobId,
        message: last.summary,
        ...(last.headline ? { headline: last.headline } : {}),
        files: last.files,
        ...(last.diffs ? { diffs: last.diffs } : {}),
        ...(last.findings ? { findings: last.findings } : {}),
        ...(last.outOfScope ? { outOfScope: last.outOfScope } : {}),
        ...(last.groups ? { groups: last.groups } : {}),
        ...(last.partial ? { partial: true } : {}),
        ...(last.needsApproval ? { needsApproval: last.needsApproval } : {}),
        ...(last.check ? { check: last.check } : {}),
        durationMs: last.durationMs,
        history: steps.length,
        thread: threadId,
        chat: chatId,
        ...(input.prototype ? { prototype: input.prototype } : {}),
        ...(draftImports ? { draftImports } : {}),
      });
      return landed;
    }
    sendJson(res, STATUS[last.reason], {
      ok: false,
      jobId: last.jobId,
      error: last.message,
      reason: last.reason,
      files: last.files,
      thread: threadId,
    });
    return false;
  }

  /** #879: a held run the designer skipped, kept as History's skipped change. */
  async function recordSkipped(session: Session, info: HeldRunInfo): Promise<void> {
    const step = (info.step ?? {}) as Partial<CheckpointInput>;
    const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
    const src = str(step.src);
    const component = str(step.component);
    const route = str(step.route);
    const author = step.author && typeof step.author === "object" ? step.author : undefined;
    await recordSkippedRun(session, {
      runId: info.id,
      prompt: saidWords(info.prompt),
      ...(info.summary ? { summary: info.summary } : {}),
      reasons: info.reasons.map(String),
      ...(step.behaviourChange?.reasons?.length ? { behaviour: step.behaviourChange.reasons } : {}),
      files: info.files,
      ...(src ? { src } : {}),
      ...(component ? { component } : {}),
      ...(route ? { route } : {}),
      ...(author ? { author } : {}),
    });
  }

  /** Ask first (#142): `POST /api/runs/approve|reject { id }`. */
  async function handleHeld(req: IncomingMessage, res: ServerResponse, action: "approve" | "reject"): Promise<void> {
    let id: string;
    try {
      const raw = JSON.parse((await readBody(req, MAX_EDIT_BODY)) || "{}") as { id?: unknown };
      if (!raw || typeof raw.id !== "string" || !raw.id) throw new BadRequest("id is required");
      id = raw.id;
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e instanceof BadRequest ? e.message : "Body must be JSON: { id }", reason: "invalid-request" });
    }
    const refused = (e: unknown) => {
      if (e instanceof HeldRunError) {
        const status = e.reason === "not-found" ? 404 : e.reason === "conflict" ? 409 : 400;
        return sendJson(res, status, { ok: false, error: e.message, reason: e.reason, ...(e.files.length ? { files: e.files } : {}) });
      }
      return sendJson(res, 500, { ok: false, error: (e as Error).message });
    };
    // #12: the held run's card (`run.state` waiting, from its edit's `done`) ends here. A held run's id is its job id.
    const runEnded = (state: "landed" | "stopped", message?: string) => {
      const chatId = thread.chatOf(id);
      try {
        opts.events?.publish({
          type: "run.state",
          ...(chatId ? { chatId } : {}),
          runId: id,
          at: new Date().toISOString(),
          state,
          ...(message ? { message } : {}),
        });
      } catch (e) {
        console.error("inspa: a run event was not sent:", e instanceof Error ? e.message : e);
      }
    };
    if (action === "reject") {
      try {
        const info = await dropHeldRun(opts.root, id);
        // #879: History keeps the skipped change (its turn shows it skipped, with "Run it now").
        const session = opts.session?.current();
        if (session) await recordSkipped(session, info).catch(() => undefined);
        thread.decided(id, "rejected");
        runEnded("stopped", "Rejected: it did not land.");
        return sendJson(res, 200, { ok: true, id });
      } catch (e) {
        return refused(e);
      }
    }
    if (st.busy || isEditRunning(opts.root) || opts.session?.isBusy()) {
      return sendJson(res, 409, { ok: false, error: "Another edit is still running. Wait for it to finish or cancel it.", reason: "busy" });
    }
    st.busy = true;
    try {
      const session = await opts.session?.ensure().catch(() => undefined);
      // Hand edits since the last step are their own step, so the approved one holds only the run's change.
      if (session && (await handEditedFiles(session).catch(() => [])).length) {
        await checkpoint(session, { kind: "manual", summary: "Edits made outside Inspa" }).catch(() => undefined);
      }
      let landed: Awaited<ReturnType<typeof landHeldRun>>;
      try {
        landed = await landHeldRun(opts.root, id);
      } catch (e) {
        return refused(e);
      }
      // A held option pick (#239) lands as the `variant` step it would have been; every other held run as a prompt step.
      const step = {
        ...landed.info.step,
        prompt: saidWords(landed.info.prompt),
        kind: landed.info.step?.["kind"] === "variant" ? "variant" : "prompt",
        runId: id,
      } as CheckpointInput;
      history.add(
        historyStep({
          prompt: landed.info.prompt,
          ...(typeof step.src === "string" ? { src: step.src } : {}),
          ...(typeof step.component === "string" ? { component: step.component } : {}),
          files: landed.files,
          summary: landed.info.summary ?? "",
        }),
      );
      st.lastEdit = undefined;
      const cp = session ? await checkpoint(session, step).catch(() => undefined) : undefined;
      await addPackages(landed.files);
      thread.decided(id, "approved", cp?.at);
      runEnded("landed");
      return sendJson(res, 200, { ok: true, id, files: landed.files, ...(cp && session ? { step: session.cur } : {}) });
    } finally {
      st.busy = false;
    }
  }

  /** RN-6, RN-7: `/api/runs/answer`, `/resolve`, `/ask` (the MCP tool `ask_designer`, held until answered) and `/questions`. */
  function runsRoute(req: IncomingMessage, res: ServerResponse, path: string): void {
    if (path === "/api/runs/questions") return sendJson(res, 200, { questions: desk.open() });
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST", "content-type": "application/json" });
      return void res.end(JSON.stringify({ error: "Use POST" }));
    }
    const fail = (e: unknown) => sendJson(res, 400, { ok: false, error: e instanceof BadRequest ? e.message : "Body must be JSON", reason: "invalid-request" });
    readBody(req, MAX_EDIT_BODY).then(async (raw) => {
      let b: Record<string, unknown>;
      try {
        b = JSON.parse(raw || "{}") as Record<string, unknown>;
        if (!b || typeof b !== "object") throw new BadRequest("Body must be a JSON object");
        // The documented commands (protocol `runs.ask`, `runs.answer`, `runs.resolve`): the route refuses what they refuse.
        if (path === "/api/runs/ask") {
          const asking = AskRunRequestSchema.safeParse(b);
          if (!asking.success) throw new BadRequest(describeIssues(asking.error));
          const q = asking.data;
          const runId = q.runId ?? desk.find(q.target);
          if (!runId) return sendJson(res, 409, { ok: false, error: "No Inspa run is going to ask for.", reason: "no-run" });
          const quick = (q.quickAnswers ?? []).filter((x) => !!x.trim()).slice(0, MAX_QUICK_ANSWERS);
          const question = { text: q.text, ...(quick.length ? { quickAnswers: quick } : {}), ...(q.target !== undefined ? { target: q.target } : {}) };
          const answer = await (askAsRun(runId, question) ?? desk.ask(runId, question));
          return sendJson(res, 200, { ok: true, runId, answer });
        }
        if (path === "/api/runs/answer") {
          const asked = AnswerRunRequestSchema.safeParse(b);
          if (!asked.success) throw new BadRequest(describeIssues(asked.error));
          const { runId, questionId, answer } = asked.data;
          const r = desk.answer(runId, questionId, answer);
          return r === "ok"
            ? sendJson(res, 200, { ok: true, runId, questionId })
            : sendJson(res, r === "not-found" ? 404 : 409, {
                ok: false,
                error: r === "not-found" ? "No such run." : "That run isn't waiting on that question.",
                reason: r,
              });
        }
        const picked = ResolveRunRequestSchema.safeParse(b);
        if (!picked.success) throw new BadRequest(describeIssues(picked.error));
        const pick = picked.data;
        const { runId } = pick;
        // RN-10: a failed run whose step was held back. `undo-step` drops the held step (its files are already back);
        // `fix` and `retry-from-last-good` keep it for the run the editor starts next, as a merge pick does.
        if (pick.kind === "failure") {
          const r = desk.pickOnFailure(runId, pick.choice);
          if (r !== "ok")
            return sendJson(res, 409, {
              ok: false,
              error: r === "not-failed" ? "That run has no failure card: nothing of it was held back." : "That run's failure card does not offer that.",
              reason: r,
            });
          if (pick.choice === "undo-step") await dropHeldEditStep(opts.root, runId).catch(() => false);
          return sendJson(res, 200, { ok: true, runId });
        }
        const r = desk.resolve(runId, pick.choice);
        return r === "ok"
          ? sendJson(res, 200, { ok: true, runId })
          : sendJson(res, r === "not-found" ? 404 : 409, {
              ok: false,
              error: r === "not-found" ? "No such run." : "That run has no clash to resolve.",
              reason: r === "not-found" ? r : "not-conflict",
            });
      } catch (e) {
        if (e instanceof BadRequest || e instanceof SyntaxError) return fail(e);
        return sendJson(res, 500, { ok: false, error: (e as Error).message });
      }
    }, fail);
  }

  const handle = function handle(req: IncomingMessage, res: ServerResponse, path: string): boolean {
    if (chatsApi(req, res, path)) return true;
    if (path === "/api/runs/held") {
      if (req.method !== "GET") {
        res.writeHead(405, { allow: "GET", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use GET" }));
        return true;
      }
      listHeldRuns(opts.root).then(
        (runs) => sendJson(res, 200, { runs: runs.map(({ step: _step, ...run }) => run) }),
        (e: unknown) => sendJson(res, 500, { error: (e as Error).message }),
      );
      return true;
    }
    if (path === "/api/runs/answer" || path === "/api/runs/resolve" || path === "/api/runs/ask" || path === "/api/runs/questions") {
      runsRoute(req, res, path);
      return true;
    }
    if (path === "/api/runs/approve" || path === "/api/runs/reject") {
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use POST" }));
        return true;
      }
      handleHeld(req, res, path === "/api/runs/approve" ? "approve" : "reject").catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: (e as Error).message });
        else res.end();
      });
      return true;
    }
    if (path === "/api/prototypes") {
      if (req.method === "GET") {
        // `promote` (#437): where the handoff would put the page by default (the sheet shows it).
        sendJson(res, 200, {
          prototypes: listPrototypes(opts.root).map((p) => {
            const t = promotionTarget(opts.root, p.slug);
            return { ...p, promote: { file: t.file, route: t.route } };
          }),
        });
      } else if (req.method === "POST") {
        handleNewPrototype(req, res).catch((e: unknown) => {
          if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message }));
          else res.end();
        });
      } else {
        res.writeHead(405, { allow: "GET, POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use GET or POST" }));
      }
      return true;
    }
    if (path === "/api/session/shots/warm") {
      // Before / after (#1369): the UI says which screen the designer is on, at what size and theme,
      // so the step shooter's page is already showing it when the next edit starts. Best effort.
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use POST" }));
        return true;
      }
      readBody(req, MAX_EDIT_BODY).then(
        (raw) => {
          let body: Record<string, unknown> = {};
          try {
            const v: unknown = JSON.parse(raw || "{}");
            if (v && typeof v === "object") body = v as Record<string, unknown>;
          } catch {
            /* an empty body warms the default view */
          }
          const view = parseShotView(body.view);
          const warm = opts.shots?.warm ?? ((r: Parameters<StepShooter["warm"]>[0]) => sharedStepShooter().warm(r));
          const status = (opts.shots?.browserStatus ?? (() => sharedScreenshotBrowser().getStatus()))();
          const ready = !!opts.shots && (!!opts.shots.warm || status.state === "ready");
          if (ready) {
            void warm({
              url: shotUrl(opts.shots!.url, parseRoute(body.route)),
              ...(view ? { viewport: { width: view.width, height: view.height } } : {}),
              ...(view?.theme ? { theme: view.theme } : {}),
            });
          }
          sendJson(res, 200, { ok: true, warming: ready });
        },
        (e: unknown) => sendJson(res, 400, { ok: false, error: (e as Error).message }),
      );
      return true;
    }
    if (path === "/api/session/thread/image") {
      // Reference images (#269): an entry's attached image, from its chat's folder.
      const q = new URL(req.url ?? "/", "http://x").searchParams;
      const img = req.method === "GET" ? thread.image(`${q.get("entry") ?? ""}/${q.get("i") ?? ""}`) : undefined;
      if (req.method !== "GET") {
        res.writeHead(405, { allow: "GET", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use GET" }));
      } else if (!img) {
        sendJson(res, 404, { error: "No such image (it may have been dropped to save space)" });
      } else {
        res.writeHead(200, { "content-type": img.mediaType, "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" });
        res.end(Buffer.from(img.data, "base64"));
      }
      return true;
    }
    if (path === "/api/session/thread") {
      if (req.method !== "GET") {
        res.writeHead(405, { allow: "GET", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use GET" }));
        return true;
      }
      const ready = opts.session?.ready() ?? Promise.resolve();
      ready.then(
        () => {
          const s = opts.session?.current();
          sendJson(res, 200, { session: s?.id ?? null, entries: thread.list(s) });
        },
        (e: unknown) => sendJson(res, 500, { error: (e as Error).message }),
      );
      return true;
    }
    if (path === "/api/timing/reloaded") {
      // Timing (#1372): the UI saw the app hot-reload; it counts for the last edit (see edit-routes/timing.ts).
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use POST" }));
        return true;
      }
      req.resume(); // the body carries nothing: the server's own clock is the time
      void st.timings.reloadSeen().then((recorded) => sendJson(res, 200, { ok: true, recorded }));
      return true;
    }
    if (path === "/api/edit" || path === "/api/edit/cancel") {
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use POST" }));
        return true;
      }
      if (path === "/api/edit/cancel") {
        // `{ runId }` (the job id, from the stream's `started`) stops that run; without it, the newest one.
        readBody(req, MAX_EDIT_BODY).then(
          (raw) => {
            let want: unknown;
            try {
              want = (JSON.parse(raw || "{}") as { runId?: unknown }).runId;
            } catch {
              want = undefined;
            }
            const job =
              (typeof want === "string" ? [...live].find((j) => j.id === want) : undefined) ??
              (typeof want === "string" ? undefined : (current ?? [...live].at(-1)));
            if (typeof want === "string" && !job) return sendJson(res, 404, { ok: false, error: "That run isn't going.", reason: "not-found" });
            job?.cancel("Cancelled from the Inspa UI");
            if (!job) setup?.abort(new Error("Cancelled from the Inspa UI"));
            sendJson(res, 200, { ok: true, cancelled: job ? job.id : null });
          },
          (e: unknown) => sendJson(res, 400, { ok: false, error: (e as Error).message }),
        );
        return true;
      }
      handleEdit(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message }));
        else res.end();
      });
      return true;
    }
    return false;
  };
  return handle;
}
