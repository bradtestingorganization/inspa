/**
 * Variants + handoff HTTP API for the local Inspa server:
 *
 *   POST /api/variants/plan { prompt, context | selection, n? } → { directions, planned, note? }
 *   POST /api/variants  { prompt, context | selection, n?, slug?, directions?, mode? }
 *                                                            → { variants: [{ id, branch, url, direction, … }], plan }
 *   GET  /api/variants                                       → { variants: [...], plan }
 *   POST /api/edit-plan { prompt, context | selection } → { plan: { steps, files, components, tokens, questions } }
 *
 * Plan first (#736): `/api/edit-plan` asks the agent for a numbered plan plus up to 3 questions,
 * read-only (422 with why when it can't). `POST /api/variants` with `plan: { steps, answers? }`
 * (and no `directions`) runs that approved plan N ways, one distinct take per option.
 *
 * Without `directions`, POST /api/variants plans them first (one agent call, #188),
 * then runs each variant with its own direction. With `directions` (the designer
 * reviewed and edited the plan), it runs those as given and `n` is their count.
 *   POST /api/handoff   { id, notes?, prompt?, selector?, beforeUrl? } → { handoff, kept }
 *   POST /api/variants/continue { id, notes?, holdForApproval? } → { ok: true, step, session, note? }  (#208, #335)
 *     With Visual only on and `holdForApproval: true`, an option that changes behaviour is held instead (#239):
 *     { ok: true, needsApproval, session, note? }. Without the field it lands as a flagged step (#415), so a client
 *     that only reads `step` keeps working; a client opts in once it can show the held answer.
 *     `mode` on POST /api/variants (#1009, E10 › CM-3e; as on POST /api/edit) is the set's leash, never saved: the
 *     options' prompts follow its Visual only, and the pick is held by it over `.inspa/controls.json`.
 *   POST /api/variants/regenerate { id, mode: "retry" | "more" } → { variants, replaced, failures, plan }  (#444)
 *   POST /api/variants/combine { picks: [{ id, hunks }], note? } → { variants, combined, plan }  (#472)
 *   POST /api/variants/keep-all                              → { ok, optionSet }  (#1309: nothing selected, every
 *                                                              option stays an explore draft set; none is picked)
 * With nothing selected (#1309, OP-3), POST/GET /api/variants also answer `optionSet`: each option kept as an explore
 * draft set on refs/inspa/explore/<session> ({ label, draft, screens: [{ route, files }], files, plan, metrics }), and
 * a pick lands the option as one step and marks the others Rejected (`kept`).
 *
 * Regenerate (#444): `retry` rebuilds one option with its same direction on a new branch and
 * removes the old one; `more` keeps option `id` and replaces every other option with a close
 * variation that starts from its code. Retries of different options run at the same time and
 * don't hold the board lock; while any runs, Pick / Hand off / a new set / More like this answer 409.
 *   POST /api/session/handoff { exclude?: number[], notes?, excludeNotes?: noteId[], commitPerStep?, push?, flowReports? }
 *                                                            → { handoff, kept }   (#221)
 *
 * The session handoff (#221) builds one `inspa/<session>` branch and draft PR from the
 * whole design session (minus unticked `exclude` steps) with `handoffSession()` from
 * @inspa/core. "Before" screenshots come from a throwaway dev server on a detached
 * worktree at the session's base commit (removed afterwards); "after" is the live app.
 * The working tree and the session are never changed. Unticking a step that a later one
 * builds on answers 409 `{ ok: false, reason: "conflict", files, error }`.
 *
 * **Pick** ("Continue with this option", #208/#335) applies the option's diff into the main working tree as a
 * `variant` step of the design session and removes every option's worktree, branch and dev server.
 * Nothing is pushed and no PR is opened: the PR comes from the session handoff. `notes` typed on the
 * picked tile are kept as a designer note of the session (pinned to the selected element), so they
 * land in that handoff PR. `POST /api/handoff` is the old "Pick and hand off" (one option, its own PR).
 * A conflict answers 409 `{ ok: false, reason: "conflict", files, error }` and changes
 * nothing (the options stay live). Once the session has steps, new options branch from
 * its latest step, so they are options of the option.
 *
 * Component-scope preview (#260): run a component edit in a scratch worktree first.
 *   POST /api/component-preview { prompt, selection | context, pagePath? } → { preview }
 *   GET  /api/component-preview                              → { preview | null }
 *   GET  /api/component-preview/shot/<i>/<before|after>      → image/png (usage close-up)
 *   POST /api/component-preview/keep { holdForApproval? }    → { ok: true, step, session } (held, with the field: { ok: true, needsApproval, session }, #239)
 *   POST /api/component-preview/discard                      → { ok: true }
 * Keep applies the preview as one session step (409 conflict like continue, preview stays);
 * Discard removes the worktree, branch and server and never touches the working tree.
 *
 * Compare with main (#303): the app from the base branch next to the session.
 *   GET  /api/compare-main            → { state: "off" | "starting" | "ready" | "error", url?, ref?, commit?, error? }
 *   POST /api/compare-main { on }     → the same; `on: true` waits until the base app serves (502 + error when it can't)
 * The base is a detached worktree + dev server (`createCompareBase` in core), stopped by `on: false` and on exit.
 *
 * `selection` is the overlay's selection (the same shape `POST /api/edit` takes); the
 * server turns it into the full agent context (surrounding source, tokens, scope), so
 * the browser UI never has to read source files. `context` is a ready-made context.
 *
 * `handleApiRequest` returns true when it handled the request, so the server
 * (#42) can mount it in front of its own routes. The board view UI calls these.
 *
 * Design check before handing off (#452): the same design-system check the session handoff
 * writes into the PR body, for the ticked steps (`exclude` = unticked), without handing off:
 *   GET /api/session/check?exclude=1,3 → { check: { findings: [{ file, line, kind, value, suggestion?, src? }],
 *                                                    contrast?: [{ file, line, foreground, background, ratio, required, large, suggestion?, src? }] } | { error } }
 * `file` is repo-relative (as in the PR body); `src` (`file:line`, app-root-relative) is the
 * JSX element the finding sits in, in the working tree, for selecting it on the canvas.
 * `explored` (DX-15, only when there is one): each explore pick the ticked steps make real, for the sheet:
 *   [{ name, picked, takes, by?, criteria, why?, notPicked: [{ option, reasons }], metric? }]
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, relative, sep } from "node:path";
import * as core from "@inspa/core";
import type {
  AgentAdapter,
  ComponentPreview,
  DevServerStarter,
  EditContext,
  EditHistory,
  HandoffOptions,
  Selection,
  Screenshotter,
  Session,
  SessionHandoffOptions,
  SessionHandoffResult,
  ApprovedPlan,
  Variant,
  VariantPlan,
} from "@inspa/core";
import { frameworkDevServer } from "./devserver.js";
import { sessionExplored } from "./explored-sheet.js";
import type { EventBus } from "./event-bus.js";
import { BodyTooLargeError, readBody, sendJson } from "./http.js";
import { handoffIdProblem } from "./handoff-body.js";
import { readSessionHandoffBody, SessionHandoffBodyError, type SessionHandoffBody } from "./session-handoff-body.js";
import { parseChatId, parseOpenTarget, parsePlanFiles, parseRoute, parseShotView, shotConditions, shotUrl, type OpenTarget } from "./edit-routes/request.js";
import { pickReasons } from "./proposals-api.js";
import { refreshDesignSystemSite } from "./routes/design-system.js";
import { readDesignSystemUrl } from "./share-snapshot-api.js";
import { changedPages } from "./edit-api.js";
import { CHAT_STATUS } from "./chats-api.js";
import { publicSession, type SessionState } from "./session-state.js";
import { ChatError, type Thread } from "./thread.js";
import { inEditRequest } from "./source-rev.js";

/** What POST /api/session/handoff passes to `handoffSession()` (tests pass a mock). */
export type SessionHandoffFn = (session: Session, opts: SessionHandoffOptions) => Promise<SessionHandoffResult>;

/** A running preview of the session's base, for the "before" screenshots. */
export interface BasePreview {
  url: string;
  stop: () => Promise<void>;
}

/** Starts a preview of `commit` (the session's base); undefined/throw = no "before" screenshots. */
export type BasePreviewFn = (root: string, commit: string) => Promise<BasePreview | undefined>;

/** What POST /api/handoff passes to `handoff()` from @inspa/core. */
export type HandoffRequest = Pick<
  HandoffOptions,
  | "root"
  | "branch"
  | "baseRef"
  | "beforeUrl"
  | "afterUrl"
  | "prompt"
  | "notes"
  | "selector"
  | "source"
  | "sourceRoot"
  | "summary"
  | "option"
  | "behaviourChange"
>;

export type HandoffFn = (req: HandoffRequest) => Promise<unknown>;

export interface VariantsApiOptions {
  /** App root (where the dev server runs). */
  root: string;
  /** Agent factory; default `getAgentFor(root, role)` (#524: `.inspa/settings.json` + env). */
  agent?: () => AgentAdapter;
  /** URL of the unmodified app, used as the "before" screenshot. */
  beforeUrl?: string;
  /** Handoff implementation. Default: `handoff` from @inspa/core (tests pass a mock). */
  handoff?: HandoffFn;
  startDevServer?: DevServerStarter;
  /**
   * Option metrics (#456, E15 › RN-13): measures the built app for each option's bundle size change. Default
   * `appBundleMeasurer()` (Vite and Next apps; others are left unmeasured); false: never build.
   */
  measureBundle?: core.BundleMeasurer | false;
  /**
   * Option metrics (#456, E15 › RN-13): the LCP change of each option's production build. Default `viteLcpMeasurer()`
   * (Vite apps, only when the screenshot browser can run); false: never measured.
   */
  measureLcp?: core.LcpMeasurer | false;
  /**
   * The event socket (#456, E15 › RN-13): after a set is made, or an option retried, varied or combined, every option's
   * metrics go out as `options.measured`, so the editor shows them without polling. Unset: nothing is published.
   */
  events?: EventBus;
  /** The design session (#208): continued options become its steps, and new options start from it. */
  session?: SessionState;
  /** Session handoff implementation (#221). Default: `handoffSession` from @inspa/core. */
  sessionHandoff?: SessionHandoffFn;
  /** After a hand-off succeeds (#1509): republish the design-system site, not awaited. Default: nothing. */
  afterSessionHandoff?: () => void;
  /** Preview of the session's base for "before" screenshots (#221). Default: a dev server on a detached worktree. */
  basePreview?: BasePreviewFn;
  /** Branch the session handoff PR targets. Default: the checked-out branch, else `main`. */
  baseRef?: string;
  /** Chain-editing history (#207), shared with the edit API: a continued option becomes an earlier step for follow-ups. */
  history?: EditHistory;
  /** The chats, shared with the edit API: a set of options is a message in one. Unset: options are in no chat. */
  chats?: Thread;
  /** Usage close-ups for component previews (#260). Default: Playwright via the shared screenshot browser. */
  screenshot?: Screenshotter;
  /**
   * Compare with main (#303): the branch the base app runs from. Default: `"baseBranch"` in
   * `inspa.config.json`, else `main`. Its dev server uses `startDevServer`.
   */
  compareRef?: string;
  /**
   * Review packet (#671): on Continue, screenshot every option of the set into the new step
   * (only when the shared screenshot browser is ready, unless `screenshot` is given), so
   * `inspa share` shows all of them. Unset: no option shots.
   */
  optionShots?: { screenshot?: Screenshotter; browserStatus?: () => core.BrowserStatus; timeoutMs?: number };
}

export interface VariantsApi {
  handle: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
  /** Current variant set (the last POST /api/variants). */
  current: () => Variant[];
  /** The running "Compare with main" base app (#303), if any. */
  compareBase: () => core.CompareBaseInfo | undefined;
  /** The live component preview (#260), if any. */
  preview: () => ComponentPreview | undefined;
  /** Stop dev servers and remove all current worktrees and branches. */
  close: () => Promise<void>;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** A continue that would clash with the designer's edits: 409 with the files (#208). */
class ConflictError extends HttpError {
  constructor(
    message: string,
    readonly files: string[],
  ) {
    super(409, message);
  }
}

const send = sendJson;

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw: string;
  try {
    raw = await readBody(req, { maxBytes: 1_000_000 });
  } catch (e) {
    if (e instanceof BodyTooLargeError) throw new HttpError(413, "Request body too large");
    throw e;
  }
  if (!raw.trim()) return {};
  try {
    const body = JSON.parse(raw) as unknown;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Body must be a JSON object");
  }
}

/**
 * Visual only (#239): the client can show a held answer (`needsApproval`, no `step`) for a pick or a kept preview.
 * A client that only reads `step` leaves it out, and a behaviour change then lands flagged instead of being held.
 */
function holdRequested(body: Record<string, unknown>): boolean {
  const v = body["holdForApproval"];
  if (v !== undefined && typeof v !== "boolean") throw new HttpError(400, `"holdForApproval" must be a boolean`);
  return v === true;
}

function str(body: Record<string, unknown>, key: string, required = false): string | undefined {
  const v = body[key];
  if (v === undefined || v === null || v === "") {
    if (required) throw new HttpError(400, `"${key}" is required`);
    return undefined;
  }
  if (typeof v !== "string") throw new HttpError(400, `"${key}" must be a string`);
  return v;
}

/** `file:line[:col]` of a source location, as the Vite plugin stamps it in `data-inspa-src`. */
function sourceSrc(t: { file: string; line: number; column?: number }): string {
  return t.column ? `${t.file}:${t.line}:${t.column}` : `${t.file}:${t.line}`;
}

/** The public shape of a variant in API responses (no absolute paths). */
function publicVariant(v: Variant) {
  return {
    id: v.id,
    letter: v.letter,
    branch: v.branch,
    url: v.url,
    changedFiles: v.changedFiles,
    summary: v.summary,
    ...(v.headline ? { headline: v.headline } : {}),
    ...(v.direction ? { direction: v.direction } : {}),
    ...(v.openPlan ? { openPlan: v.openPlan } : {}),
    ...(v.attempt ? { attempt: v.attempt } : {}),
    ...(v.basedOn ? { basedOn: v.basedOn } : {}),
    ...(v.combinedFrom ? { combinedFrom: v.combinedFrom } : {}),
    outsideScope: v.outsideScope ?? [],
    diffs: v.diffs ?? [],
    ...(v.findings ? { findings: v.findings } : {}),
    ...(v.behaviourChange ? { behaviourChange: v.behaviourChange } : {}),
    ...(v.model ? { model: v.model } : {}),
    ...(v.elapsedMs !== undefined ? { elapsedMs: v.elapsedMs } : {}),
    ...(v.metrics ? { metrics: v.metrics } : {}),
  };
}

/** `{ uncommittedFiles, uncommittedNote }` when the designer has uncommitted work, else `{}` (#192). */
function uncommittedField(count: number, from: "head" | "session" = "head") {
  const note = core.uncommittedNote(count, from);
  return note ? { uncommittedFiles: count, uncommittedNote: note } : {};
}

function publicPlan(plan: VariantPlan | undefined) {
  if (!plan) return undefined;
  return { planned: plan.planned, ...(plan.note ? { note: plan.note } : {}) };
}

/** What an open run is told about the project (#1133): core's `openRunContext`. */
type OpenRunContext = ReturnType<typeof core.openRunContext>["openRun"];

/** Build the agent context for an overlay selection, like `POST /api/edit` does. */
function contextFromSelection(root: string, raw: unknown): EditContext {
  const selection = raw as Selection;
  if (!selection || typeof selection !== "object" || typeof selection.src !== "string" || !selection.src) {
    throw new HttpError(400, `"selection.src" is required`);
  }
  try {
    // Every location of the selection (the element, its call site, its definition, each other element of a
    // multi-selection) is resolved by the one resolver before any of them is used (#1422): what the agent is
    // told, and the source it is shown, come from that one checked read.
    const resolved = core.resolveSelection(root, selection);
    const target = core.plainLocation(resolved.at);
    if (typeof selection.component === "string" && selection.component) target.component = selection.component;
    return core.projectContext({ root, target, selection: resolved, prompt: "" });
  } catch (err) {
    throw new HttpError(400, `Bad selection: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function gitOut(cwd: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((ok) => execFile("git", args, { cwd, windowsHide: true }, (err, stdout) => ok({ code: err ? 1 : 0, out: String(stdout ?? "").trim() })));
}

/**
 * Default {@link BasePreviewFn}: a detached worktree at `commit` under `.inspa/worktrees/`
 * plus a dev server in it (the variants' starter). `stop()` kills the server and removes
 * the worktree. Branches are never created.
 */
export function worktreePreview(start: DevServerStarter = frameworkDevServer()): BasePreviewFn {
  return async (root, commit) => {
    const prefix = (
      await core.repoPaths(root).then(
        (r) => r.prefix,
        () => "",
      )
    ).replace(/\/+$/, "");
    const dir = join(root, ".inspa", "worktrees", `session-base-${commit.slice(0, 10)}-${process.pid}`);
    await core.ensureScratchDir(root);
    await mkdir(join(root, ".inspa", "worktrees"), { recursive: true });
    if (existsSync(dir)) await gitOut(root, ["worktree", "remove", "--force", dir]);
    const add = await gitOut(root, ["worktree", "add", "--detach", dir, commit]);
    if (add.code !== 0) throw new Error(`git worktree add failed for ${commit}`);
    const remove = async () => {
      // A successful remove unregisters the worktree itself; prune only after a failed one (#657).
      if ((await gitOut(root, ["worktree", "remove", "--force", dir])).code === 0) return;
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      await gitOut(root, ["worktree", "prune"]);
    };
    try {
      const server = await start({ cwd: prefix ? join(dir, prefix) : dir, port: await core.getFreePort() });
      return {
        url: server.url,
        stop: async () => {
          await server.stop().catch(() => undefined);
          await remove();
        },
      };
    } catch (e) {
      await remove();
      throw e;
    }
  };
}

export function createVariantsApi(options: VariantsApiOptions): VariantsApi {
  // Dev servers for options and previews pick `next dev` or Vite per worktree (#1083).
  const opts = { ...options, startDevServer: options.startDevServer ?? frameworkDevServer() };
  const measureBundle = options.measureBundle === false ? undefined : (options.measureBundle ?? core.appBundleMeasurer());
  const measureLcp = options.measureLcp === false ? undefined : (options.measureLcp ?? core.viteLcpMeasurer());
  let variants: Variant[] = [];
  /** `options.measured` (#456): the set as the options route now serves it. Advice: a refused event never fails the request. */
  const publishMeasured = (reason: "made" | "retried" | "more" | "combined"): void => {
    if (!options.events) return;
    try {
      options.events.publish({
        type: "options.measured",
        reason,
        options: variants.map((v) => ({ id: v.id, letter: v.letter, ...(v.metrics ? { metrics: v.metrics } : {}) })),
      });
    } catch (e) {
      console.warn(`[inspa] options.measured was not published: ${(e as Error).message}`);
    }
  };
  let lastPlan: VariantPlan | undefined;
  let lastPrompt = "";
  let lastUncommitted = 0;
  let lastFrom: "head" | "session" = "head";
  let lastSource: EditContext["target"] | undefined;
  let lastContext: EditContext | undefined;
  /** Plan first (#736): the approved plan the live options carry out (kept for Retry / More like this). */
  let lastApproved: ApprovedPlan | undefined;
  /** The last set's open run (#1308): nothing was selected; Retry, More like this and Combine stay open runs. */
  let lastOpenRun: OpenRunContext | undefined;
  /** Decision memory (#686, E15 › RN-13): the criteria set in the composer before ×3, kept with the live set. */
  let lastCriteria: string[] | undefined;
  /**
   * CM-3e (#1009): the leash the live set was asked with (`mode`), never saved. Its options' prompts follow its Visual
   * only (Retry, More like this and Combine too), and the pick is held by its rules over the project's controls.
   */
  let lastLeash: core.RunLeash | undefined;
  /** The options' task fields from the set's leash: the Visual only rule in each prompt follows it. */
  const leashTask = (): { visualOnly?: boolean } => (lastLeash?.visualOnly === undefined ? {} : { visualOnly: lastLeash.visualOnly });
  /**
   * OP-3 drafts (#1309): the live open set's name on the explore ref. Each option of an open ×3 is kept as an explore
   * draft set (`core.keepOpenOptions`) as soon as it is made, so the decide strip can preview it across screens.
   */
  let lastOptionSet: string | undefined;
  let lastOptionSetError: string | undefined;
  /** The chat message that offers the live set. */
  let lastMessage: string | undefined;

  /** The live set as its message shows it, after it was made, retried or combined. */
  const offerInChat = (): void => {
    if (!lastMessage) return;
    opts.chats?.offer(
      lastMessage,
      variants.map((v) => ({
        letter: v.letter,
        ...((v.headline ?? v.direction?.name) ? { name: v.headline ?? v.direction?.name } : {}),
        ...(v.summary ? { summary: v.summary } : {}),
        files: v.changedFiles,
      })),
    );
  };

  /**
   * Keep the live open options as explore draft sets (#1309), replacing the set's earlier drafts (after a Retry or a
   * Combine). Best effort: a failure is reported with the options, never fails them. Never touches the working tree.
   */
  async function keepOpenSet(): Promise<void> {
    lastOptionSetError = undefined;
    if (!lastOpenRun || !opts.session || variants.length === 0) return;
    try {
      const session = await opts.session.ensure();
      let name = lastOptionSet;
      if (name) {
        const old = await core.readOptionSet(opts.root, session.id, name);
        const ids = (old?.options ?? []).map((o) => o.draft).filter((d): d is string => !!d);
        if (ids.length) await core.deleteExploreDrafts(opts.root, session.id, ids);
      } else {
        const base = core.slugify(lastPrompt).slice(0, 40).replace(/-+$/, "") || "options";
        name = base;
        for (let i = 2; await core.readOptionSet(opts.root, session.id, name); i++) name = `${base}-${i}`;
      }
      await core.keepOpenOptions(opts.root, {
        session: session.id,
        name,
        prompt: lastPrompt,
        options: variants.map((v) => ({
          letter: v.letter,
          baseCommit: v.baseCommit,
          branch: v.branch,
          ...(v.openPlan ? { openPlan: v.openPlan } : {}),
          ...(v.direction ? { direction: v.direction } : {}),
          ...(v.summary ? { summary: v.summary } : {}),
          ...(v.headline ? { headline: v.headline } : {}),
          ...(v.metrics ? { metrics: v.metrics } : {}),
        })),
        ...(lastCriteria?.length ? { criteria: lastCriteria } : {}),
      });
      lastOptionSet = name;
    } catch (e) {
      lastOptionSetError = e instanceof Error ? e.message : String(e);
    }
  }

  /** `{ optionSet }` for the live open set (#1309): per option its label, screens with their takes, files and metrics. */
  async function optionSetField(): Promise<Record<string, unknown>> {
    if (lastOptionSetError) return { optionSetError: lastOptionSetError };
    if (!lastOptionSet || !opts.session) return {};
    const session = opts.session.current();
    if (!session) return {};
    const set = await core.readOptionSet(opts.root, session.id, lastOptionSet).catch(() => undefined);
    return set ? { optionSet: set } : {};
  }
  let busy = false;
  /** Options being retried / made more like (#444), by id: they run outside `busy`. */
  const regenerating = new Map<string, "retry" | "more">();
  // #524: the provider and model come from .inspa/settings.json (+ env), read on every run.
  const agentFor = (role: core.ModelRole): AgentAdapter => (opts.agent ? opts.agent() : core.getAgentFor(opts.root, role));

  let preview: ComponentPreview | undefined;

  // Compare with main (#303): one base app at a time, independent of the variants lock (it can take a while to start).
  const compareBase = core.createCompareBase({
    root: opts.root,
    ...(opts.compareRef ? { ref: opts.compareRef } : {}),
    ...(opts.startDevServer ? { startDevServer: opts.startDevServer } : {}),
  });
  let compareState: "off" | "starting" | "ready" | "error" = "off";
  let compareError: string | undefined;

  function publicCompare() {
    const info = compareBase.current();
    if (compareState === "ready" && info) {
      return { state: "ready", url: info.url, ref: info.ref, resolvedRef: info.resolvedRef, commit: info.commit };
    }
    return compareState === "error" ? { state: "error", error: compareError ?? "Unknown error" } : { state: compareState };
  }

  /** GET /api/compare-main → state; POST { on } starts (waits until it serves) or stops the base app. */
  async function handleCompare(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === "GET") return send(res, 200, publicCompare());
    if (req.method !== "POST") return send(res, 405, { error: "Method not allowed" });
    const body = await readJson(req);
    if (typeof body["on"] !== "boolean") return send(res, 400, { error: `"on" must be true or false` });
    if (!body["on"]) {
      compareState = "off";
      compareError = undefined;
      await compareBase.stop();
      return send(res, 200, publicCompare());
    }
    compareState = "starting";
    compareError = undefined;
    try {
      await compareBase.start();
      compareState = "ready";
      send(res, 200, publicCompare());
    } catch (e) {
      // Turned off meanwhile: report that, not the start's error.
      if (compareState !== "starting") return send(res, 200, publicCompare());
      compareState = "error";
      compareError = e instanceof Error ? e.message : String(e);
      send(res, 502, publicCompare());
    }
  }

  const closePreview = async () => {
    const old = preview;
    preview = undefined;
    if (old) await core.discardComponentPreview({ root: opts.root, preview: old });
  };

  const close = async () => {
    const old = variants;
    variants = [];
    lastPlan = undefined;
    if (old.length) await core.cleanupVariants({ root: opts.root, variants: old });
    await closePreview();
    compareState = "off";
    await compareBase.stop();
  };

  /**
   * Nothing selected (#1308, OP-3): `target: { kind: "open" }` with no selection or context. The run is anchored on the
   * app's entry (as `POST /api/edit`'s open run) and carries the open-run context; undefined for any other request.
   */
  function readOpenTarget(body: Record<string, unknown>): { openRun: OpenRunContext; anchor: string } | undefined {
    if (body["selection"] !== undefined || body["context"] !== undefined || body["target"] === undefined) return undefined;
    let target: OpenTarget | undefined;
    try {
      target = parseOpenTarget(body["target"]);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const { openRun, anchor } = core.openRunContext(opts.root, target);
    if (!anchor) throw new HttpError(422, "Couldn't find where this app starts, so there is nothing to search from. Select what to change first.");
    return { openRun, anchor };
  }

  /** An open run's `file:line` anchor as a server-made selection token (#1387); the plain location when none can be made. */
  function openAnchorSrc(anchor: string): string {
    const [, file = anchor, line = "1"] = /^(.+):(\d+)$/.exec(anchor) ?? [];
    return core.screenSelectionSrc(opts.root, { page: { file, line: Number(line) } });
  }

  function readRequest(body: Record<string, unknown>) {
    const prompt = str(body, "prompt", true)!;
    const open = readOpenTarget(body);
    // An open run's anchor is a selection token the server makes itself, as `POST /api/edit`'s is (#1387), so a
    // zero-config app takes it.
    const context = open
      ? contextFromSelection(opts.root, { src: openAnchorSrc(open.anchor) })
      : body["selection"] !== undefined
        ? contextFromSelection(opts.root, body["selection"])
        : (body["context"] as EditContext | undefined);
    if (!context || typeof context !== "object" || !context.target?.file || !context.target.line) {
      throw new HttpError(400, `"context.target" with file and line (or a "selection" with src) is required`);
    }
    // A ready-made context names its element as an object, which no token can come with: in a session
    // whose locations are read at run time it cannot be proven, and is refused (#1422).
    if (body["selection"] === undefined && !open) core.refuseUnprovable(opts.root, context.target);
    const n = body["n"] === undefined ? 3 : Number(body["n"]);
    if (!Number.isInteger(n) || n < 1 || n > 26) throw new HttpError(400, `"n" must be an integer from 1 to 26`);
    return { prompt, context, n, ...(open ? { openRun: open.openRun } : {}) };
  }

  async function postPlan(body: Record<string, unknown>) {
    const { prompt, context, n, openRun } = readRequest(body);
    // Nothing selected (#1308): no element to plan directions for; each option plans its own screens and files.
    if (openRun) {
      const directions = Array.from({ length: n }, (_, i) => ({ name: `Option ${String.fromCharCode(65 + (i % 26))}`, changes: [] as string[] }));
      return { directions, planned: false, note: "Nothing was selected: each option picks the screens and files it changes." };
    }
    const plan = await core.planVariants({ agent: agentFor("plan"), prompt, context, n, cwd: opts.root });
    return { directions: plan.directions, planned: plan.planned, ...(plan.note ? { note: plan.note } : {}) };
  }

  /** Plan first (#736): `POST /api/edit-plan { prompt, selection | context }` → `{ plan }`. Never edits. */
  async function postEditPlan(body: Record<string, unknown>) {
    // Plan first with nothing selected (#1308, OP-3): the open run's plan step alone; approving sends `plan.files` to
    // `POST /api/edit` with the same target, and that run edits only those files.
    const open = readOpenTarget(body);
    if (open) {
      const prompt = str(body, "prompt", true)!;
      const { openRun, anchor } = open;
      try {
        return { plan: await core.planOpenEdit({ agent: agentFor("plan"), prompt, openRun, anchor, cwd: opts.root }) };
      } catch (e) {
        if (e instanceof core.EditPlanError) throw new HttpError(422, e.message);
        throw e;
      }
    }
    const { prompt, context } = readRequest(body);
    try {
      return { plan: await core.planEdit({ agent: agentFor("plan"), prompt, context, cwd: opts.root }) };
    } catch (e) {
      if (e instanceof core.EditPlanError) throw new HttpError(422, e.message);
      throw e;
    }
  }

  /** An approved open plan's files (#1308) in a request body: root-relative, inside the project. */
  function readPlanFiles(body: Record<string, unknown>): string[] {
    try {
      return parsePlanFiles((body["plan"] as { files?: unknown } | null)?.files);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
  }

  /** The approved plan (#736) in a request body, or undefined. */
  function readApprovedPlan(body: Record<string, unknown>): ApprovedPlan | undefined {
    if (body["plan"] === undefined) return undefined;
    try {
      return core.normalizeApprovedPlan(body["plan"]);
    } catch (e) {
      throw new HttpError(400, `Bad "plan": ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Options and previews are made from a commit (the session's latest step, else HEAD), not from the
   * files on disk. Before anything is planned or created: the element's file there must be the text
   * its location was proven against (#1422).
   */
  function assertAtBase(context: EditContext): void {
    const session = opts.session?.current();
    const from = session && session.cur > 0 ? session.checkpoints[session.cur]!.sha : "HEAD";
    core.assertSourceAtCommit(opts.root, from, [context.target, ...(context.also ?? []).map((a) => a.target)]);
  }

  /** `POST /api/variants`: a message in a chat, whatever becomes of its options. */
  async function postVariants(body: Record<string, unknown>) {
    const { chats } = opts;
    let chat: string | undefined;
    let message: ReturnType<Thread["start"]> | undefined;
    try {
      const made = await makeVariants(body, async (prompt, context) => {
        const session = chats && (await opts.session?.ensure().catch(() => undefined));
        try {
          chat = parseChatId(body["chat"]);
          if (chat) chats?.assertIn(chat, session?.id);
        } catch (e) {
          throw new HttpError(e instanceof ChatError ? CHAT_STATUS[e.reason] : 400, (e as Error).message);
        }
        message = chats?.start({
          prompt,
          selection: { src: sourceSrc(context.target), ...(context.target.component ? { component: context.target.component } : {}) },
          ...(session ? { session: session.id } : {}),
          ...(chat ? { chat } : {}),
        });
      });
      if (!chats || !message) return made;
      lastMessage = message.id;
      offerInChat();
      chats.finish(message.id, { type: "done", files: [] });
      return { ...made, chat: message.chat };
    } catch (e) {
      if (message) chats?.finish(message.id, { type: "error", message: (e as Error).message, reason: "agent-failed" });
      throw e;
    }
  }

  /** `begin` is told once the request is known to be good, before anything runs. */
  async function makeVariants(body: Record<string, unknown>, begin: (prompt: string, context: EditContext) => Promise<void>) {
    let leash: core.RunLeash | undefined;
    try {
      leash = core.parseRunLeash(body["mode"]);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const req = readRequest(body);
    const { prompt, context } = req;
    const { criteria } = decisionFields({ criteria: body["criteria"] });
    assertAtBase(context);
    let n = req.n;
    const slug = str(body, "slug") ?? core.slugify(prompt);
    const agent = agentFor("options");
    const approved = readApprovedPlan(body);
    // Nothing selected (#1308, OP-3): every option is an open run in its own sandbox. It plans there (its screens and
    // files) and edits only those; with an approved plan's `files`, every option keeps to those.
    let openRun = req.openRun;
    if (openRun && approved) {
      const files = readPlanFiles(body);
      if (files.length) openRun = { ...openRun, plan: { items: files.map((file) => ({ file })) } };
    }
    await begin(prompt, context);
    let plan: VariantPlan;
    if (openRun && !approved && body["directions"] === undefined) {
      // No element to plan directions for: each option is its own take, planned in its own sandbox.
      plan = {
        directions: Array.from({ length: n }, (_, i) => ({ name: `Option ${String.fromCharCode(65 + (i % 26))}`, changes: [] })),
        planned: false,
        note: "Nothing was selected: each option picks the screens and files it changes.",
      };
    } else if (approved && body["directions"] === undefined) {
      // Plan first (#736): every option carries out the approved plan, each as a distinct take on it.
      plan = {
        directions: Array.from({ length: n }, (_, i) => ({ name: `Option ${String.fromCharCode(65 + (i % 26))}`, changes: [] })),
        planned: false,
        note: `Each option carries out your approved ${approved.steps.length}-step plan its own way.`,
      };
    } else if (body["directions"] !== undefined) {
      let directions;
      try {
        directions = core.normalizeDirections(body["directions"]);
      } catch (e) {
        throw new HttpError(400, `Bad "directions": ${e instanceof Error ? e.message : String(e)}`);
      }
      if (directions.length < 1) throw new HttpError(400, `"directions" must list at least one direction`);
      n = directions.length;
      plan = { directions, planned: directions.some((d) => d.changes.length > 0) };
    } else {
      plan = await core.planVariants({ agent: agentFor("plan"), prompt, context, n, cwd: opts.root });
    }
    // Once the session has steps, options branch from its latest step (#208), else from HEAD.
    // Either way, say when the designer's other work is left out (#192).
    const s = opts.session?.current();
    const from = s && s.cur > 0 ? s.checkpoints[s.cur]!.sha : undefined;
    lastFrom = from ? "session" : "head";
    lastUncommitted = s && from ? (await core.handEditedFiles(s)).length : await core.countUncommittedFiles(opts.root);
    // A new request replaces the previous (unpicked) set.
    await close();
    variants = await core.createVariants({
      root: opts.root,
      n,
      slug,
      task: {
        prompt,
        context,
        ...(approved ? { plan: approved } : {}),
        ...(openRun ? { openRun } : {}),
        ...(leash?.visualOnly === undefined ? {} : { visualOnly: leash.visualOnly }),
      },
      // Directions without changes (the fallback's "Option A", …) run as "a distinct take".
      directions: plan.directions,
      agent,
      startDevServer: opts.startDevServer,
      ...(measureBundle ? { measureBundle } : {}),
      ...(measureLcp ? { measureLcp } : {}),
      ...(from ? { from } : {}),
    });
    lastPlan = plan;
    lastPrompt = prompt;
    lastSource = context.target;
    lastContext = context;
    lastApproved = approved;
    lastOpenRun = openRun;
    lastCriteria = criteria;
    lastLeash = leash;
    lastOptionSet = undefined;
    await keepOpenSet();
    publishMeasured("made");
    return {
      variants: variants.map(publicVariant),
      plan: publicPlan(plan),
      ...uncommittedField(lastUncommitted, lastFrom),
      ...(await optionSetField()),
    };
  }

  /** Retry one option, or More like this (#444). Runs outside the board lock; see `handle`. */
  async function postRegenerate(body: Record<string, unknown>) {
    const id = str(body, "id", true)!;
    const mode = body["mode"];
    if (mode !== "retry" && mode !== "more") throw new HttpError(400, `"mode" must be "retry" or "more"`);
    const target = variants.find((v) => v.id === id);
    if (!target || !lastContext) throw new HttpError(404, `No live variant "${id}". Create variants first.`);
    if (busy) throw new HttpError(409, "Another variants or handoff request is still running");
    const letter = target.letter.toUpperCase();
    if (regenerating.has(id)) throw new HttpError(409, `Option ${letter} is already being regenerated`);
    if (mode === "more" && regenerating.size) throw new HttpError(409, "Wait for the other options to finish regenerating");
    if ([...regenerating.values()].includes("more")) throw new HttpError(409, "More like this is still running");
    if (mode === "more" && variants.length < 2) throw new HttpError(400, "There are no other options to replace");
    const ids = mode === "more" ? variants.map((v) => v.id) : [id];
    for (const x of ids) regenerating.set(x, mode);
    try {
      const run = mode === "retry" ? core.regenerateVariant : core.moreLikeVariant;
      const r = await run({
        root: opts.root,
        variants,
        id,
        task: {
          prompt: lastPrompt,
          context: lastContext,
          ...(lastApproved ? { plan: lastApproved } : {}),
          ...(lastOpenRun ? { openRun: lastOpenRun } : {}),
          ...leashTask(),
        },
        agent: agentFor("options"),
        ...(opts.startDevServer ? { startDevServer: opts.startDevServer } : {}),
        ...(measureBundle ? { measureBundle } : {}),
        ...(measureLcp ? { measureLcp } : {}),
      });
      // Other retries may have finished meanwhile: swap in only what this run replaced.
      const fresh = new Map(r.variants.map((v) => [v.id, v]));
      variants = variants.map((v) => (r.replaced[v.id] ? fresh.get(r.replaced[v.id]!)! : v));
      if (Object.keys(r.replaced).length) publishMeasured(mode === "retry" ? "retried" : "more");
      // OP-3 drafts (#1309): the open set's explore drafts follow the replaced options.
      if (Object.keys(r.replaced).length) await keepOpenSet();
      offerInChat();
      return {
        variants: variants.map(publicVariant),
        replaced: r.replaced,
        failures: r.failures,
        plan: publicPlan(lastPlan),
        ...(await optionSetField()),
      };
    } finally {
      for (const x of ids) regenerating.delete(x);
    }
  }

  /** Combine options (#472): one new option from the ticked hunks of 2+ options. Runs under the board lock. */
  async function postCombine(body: Record<string, unknown>) {
    const raw = body["picks"];
    if (!Array.isArray(raw)) throw new HttpError(400, `"picks" must be a list of { id, hunks }`);
    const picks = raw.map((p) => {
      const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
      const hunks = Array.isArray(o["hunks"]) ? o["hunks"].filter((h): h is string => typeof h === "string") : null;
      if (typeof o["id"] !== "string" || !hunks) throw new HttpError(400, `Each pick needs an "id" and a "hunks" list`);
      return { id: o["id"], hunks };
    });
    const note = str(body, "note");
    if (!lastContext || variants.length === 0) throw new HttpError(404, "No live variants. Create variants first.");
    try {
      const r = await core.combineVariants({
        root: opts.root,
        variants,
        picks,
        ...(note ? { note } : {}),
        task: {
          prompt: lastPrompt,
          context: lastContext,
          ...(lastApproved ? { plan: lastApproved } : {}),
          ...(lastOpenRun ? { openRun: lastOpenRun } : {}),
          ...leashTask(),
        },
        agent: agentFor("options"),
        ...(opts.startDevServer ? { startDevServer: opts.startDevServer } : {}),
        ...(measureBundle ? { measureBundle } : {}),
        ...(measureLcp ? { measureLcp } : {}),
      });
      variants = r.variants;
      publishMeasured("combined");
      offerInChat();
      await keepOpenSet();
      return { variants: variants.map(publicVariant), combined: r.combined, plan: publicPlan(lastPlan), ...(await optionSetField()) };
    } catch (e) {
      if (e instanceof core.CombineError) throw new HttpError(400, e.message);
      throw e;
    }
  }

  /** The pick, on the message that offered the set: it is that message's change now. */
  function keepInChat(picked: Variant, route: string | undefined, how: { stepAt?: string; approval?: Parameters<Thread["keep"]>[2]["approval"] }): void {
    if (lastMessage)
      opts.chats?.keep(lastMessage, picked.letter, { files: picked.changedFiles, pages: changedPages(opts.root, picked.changedFiles, route), ...how });
    lastMessage = undefined;
  }

  async function postContinue(body: Record<string, unknown>) {
    const id = str(body, "id", true)!;
    const hold = holdRequested(body);
    const picked = variants.find((v) => v.id === id);
    if (!picked) throw new HttpError(404, `No live variant "${id}". Create variants first.`);
    if (!opts.session) throw new HttpError(501, "Design sessions aren't available on this server");
    if (core.isEditRunning(opts.root)) throw new HttpError(409, "An edit is still running. Wait for it to finish.");
    let session;
    try {
      session = await opts.session.ensure();
    } catch (e) {
      throw new HttpError(500, `Couldn't start a design session: ${e instanceof Error ? e.message : String(e)}`);
    }
    // Before / after (#1369): where the designer is, when the request says (`route`, `view`).
    const pickRoute = parseRoute(body.route);
    const pickConditions = shotConditions(parseShotView(body.view), pickRoute);
    // Flow-level options (#258): `keepRejected: true` (the session's name as the pick's name) or a name keeps
    // the options that lost as Rejected explore drafts on `refs/inspa/explore/<session>`, never in the tree.
    // OP-3 drafts (#1309): an open set's options are already explore drafts; the pick marks the losers below instead.
    const openSet = lastOptionSet;
    const keepName = openSet ? undefined : keepRejectedName(body["keepRejected"], session.name);
    const why = str(body, "why");
    // Decision memory (#686): criteria added at the pick replace the composer's; the votes and why each loser lost.
    const decision = decisionFields({ criteria: body["criteria"], votes: body["votes"], rejected: body["rejected"] });
    const criteria = decision.criteria ?? lastCriteria;
    let kept: { ref: string; takes: core.KeptTake[] } | undefined;
    let keptError: string | undefined;
    try {
      // Ask first (#142, #848) and Visual only (#239): an option the ask-first rules stop (too many files, a new
      // dependency, a locked element, a change to behaviour) is held for approval, not applied (approve lands it).
      // Only when the client says it can show the held answer: otherwise it lands flagged, as before (#415).
      // CM-3e (#1009): held by the set's own leash, when it was asked with one, over the project's controls.
      const controls = core.applyLeash(core.readAgentControls(opts.root), lastLeash);
      const asked = hold ? await core.optionAskFirst(opts.root, picked, controls) : undefined;
      if (asked?.verdict.needsApproval) {
        const needsApproval = await core.holdOption({
          session,
          variant: picked,
          variants,
          prompt: lastPrompt,
          ...(lastSource ? { src: `${lastSource.file}:${lastSource.line}` } : {}),
          ...(lastSource?.component ? { component: lastSource.component } : {}),
          rules: controls.approval,
          ...asked,
        });
        variants = [];
        lastPlan = undefined;
        keepInChat(picked, pickRoute, { approval: needsApproval });
        const note = await keepPickNote(session, picked, str(body, "notes"));
        return { ok: true, needsApproval, session: publicSession(session), ...(note ? { note } : {}) };
      }
      const step = await core.continueWithVariant({
        session,
        variant: picked,
        variants,
        prompt: lastPrompt,
        ...(keepName
          ? {
              keepRejected: {
                name: keepName,
                ...(why ? { why } : {}),
                ...(criteria?.length ? { criteria } : {}),
                ...(decision.votes?.length ? { votes: decision.votes } : {}),
                ...(decision.rejected ? { rejected: decision.rejected } : {}),
                // DX-8 (#1313): the losers remember the screen they were options for, so its explore pile finds them.
                ...(pickRoute ? { parent: { route: pickRoute } } : {}),
                done: (k: core.KeepRejectedOptionsResult | undefined, e?: unknown) => {
                  if (k) kept = { ref: k.ref, takes: k.takes };
                  if (e !== undefined) keptError = e instanceof Error ? e.message : String(e);
                },
              },
            }
          : {}),
        ...(lastSource ? { src: `${lastSource.file}:${lastSource.line}` } : {}),
        ...(lastSource?.component ? { component: lastSource.component } : {}),
        ...(opts.optionShots ? { shots: opts.optionShots } : {}),
        // Before / after (#1369): the main app before and after the pick, like a prompt step.
        ...(opts.optionShots && opts.beforeUrl
          ? {
              stepShots: {
                url: shotUrl(opts.beforeUrl, pickRoute),
                ...(lastSource ? { selector: core.srcSelector(sourceSrc(lastSource)) } : {}),
                ...(pickConditions ? { conditions: pickConditions } : {}),
                ...opts.optionShots,
              },
              onStepShots: (after: Promise<unknown>, n: number) => opts.session?.track(after, n),
            }
          : {}),
      });
      // Follow-up prompts ("a bit softer") see the option as the step before them (#207).
      opts.history?.add(
        core.historyStep({
          prompt: lastPrompt,
          ...(step.src ? { src: step.src } : {}),
          ...(step.component ? { component: step.component } : {}),
          files: picked.changedFiles,
          summary: `Continued with ${step.summary ?? "an option"}${picked.summary ? `: ${picked.summary}` : ""}`,
          diffs: picked.diffs,
        }),
      );
      variants = [];
      lastPlan = undefined;
      lastCriteria = undefined;
      keepInChat(picked, pickRoute, { stepAt: step.at });
      if (openSet) {
        // OP-3 drafts (#1309): the pick landed as one step; its explore draft goes, the others stay Rejected with the
        // criteria and reasons, and the pick's record lists every take. Best effort: the pick already happened.
        lastOptionSet = undefined;
        try {
          const set = await core.pickOpenOption(opts.root, session.id, openSet, {
            picked: picked.letter,
            ...(why ? { why } : {}),
            ...(criteria?.length ? { criteria } : {}),
            ...(decision.rejected ? { rejected: decision.rejected } : {}),
            step: session.cur,
          });
          kept = {
            ref: core.exploreRef(session.id),
            takes: set.options.map((o) => ({
              option: o.label,
              letter: o.label,
              verdict: o.verdict === "picked" ? "picked" : "rejected",
              ...(o.draft && o.verdict !== "picked" ? { explore: o.draft } : {}),
              files: o.verdict === "picked" ? [] : o.files,
            })),
          };
        } catch (e) {
          keptError = e instanceof Error ? e.message : String(e);
        }
      }
      const note = await keepPickNote(session, picked, str(body, "notes"));
      return {
        ok: true,
        step: { n: session.cur, kind: step.kind, prompt: step.prompt, summary: step.summary },
        session: publicSession(session),
        ...(note ? { note } : {}),
        ...(kept ? { kept } : {}),
        ...(keptError ? { keptError } : {}),
      };
    } catch (e) {
      if (e instanceof core.SessionConflictError) throw new ConflictError(e.message, e.files);
      throw e;
    }
  }

  /**
   * Keep all (#1309, OP-3): every option of the live open set stays an explore draft set, none is picked, and the
   * options' sandboxes are removed. The working tree is untouched. 404 when there is no live open set.
   */
  async function postKeepAll(_body: Record<string, unknown>) {
    const name = lastOptionSet;
    const session = opts.session?.current();
    if (!name || !session || variants.length === 0) throw new HttpError(404, "No live options to keep. Create options with nothing selected first.");
    const set = await core.keepAllOpenOptions(opts.root, session.id, name);
    lastOptionSet = undefined;
    lastCriteria = undefined;
    await close();
    return { ok: true, optionSet: set };
  }

  /** #258: the pick's name its losing options are kept under: a name as given, or the session's name for `true`. */
  function keepRejectedName(raw: unknown, sessionName: string): string | undefined {
    if (typeof raw === "string" && raw.trim()) return raw.trim();
    if (raw !== true) return undefined;
    return core.slugify(sessionName).slice(0, 48).replace(/-+$/, "") || "options";
  }

  /**
   * Decision memory (#686, E15 › RN-13): `criteria`, `votes` (`[{ letter, who?, reason? }]`) and `rejected` (option
   * letter → why it lost) of a ×3 request or pick, checked with the drafts' pick rules (`pickReasons`): strings only,
   * one line each, capped. Option letters are taken in either case. 400 on a bad shape, so nothing is lost silently.
   */
  function decisionFields(raw: { criteria?: unknown; votes?: unknown; rejected?: unknown }): {
    criteria?: string[];
    votes?: Array<{ letter: string; who?: string; reason?: string }>;
    rejected?: Record<string, string>;
  } {
    const upper = (v: unknown) =>
      Array.isArray(v)
        ? v.map((x) =>
            x && typeof x === "object" && typeof (x as { letter?: unknown }).letter === "string"
              ? { ...x, letter: (x as { letter: string }).letter.toUpperCase() }
              : x,
          )
        : v;
    const upperKeys = (v: unknown) =>
      v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k.toUpperCase(), x])) : v;
    let r;
    try {
      r = pickReasons({
        ...(raw.criteria !== undefined ? { criteria: raw.criteria } : {}),
        ...(raw.votes !== undefined ? { votes: upper(raw.votes) } : {}),
        ...(raw.rejected !== undefined ? { rejected: upperKeys(raw.rejected) } : {}),
      });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : String(e));
    }
    return {
      ...(r.criteria?.length ? { criteria: [...r.criteria] } : {}),
      ...(r.votes?.length ? { votes: r.votes.map((v) => ({ ...v })) } : {}),
      ...(r.rejected && Object.keys(r.rejected).length ? { rejected: { ...r.rejected } } : {}),
    };
  }

  /** The picked tile's notes become a session note (#335), pinned to the selected element (else the first changed file). */
  async function keepPickNote(session: Session, picked: Variant, text: string | undefined) {
    if (!text?.trim()) return undefined;
    const file = picked.changedFiles?.[0];
    const src = lastSource ? sourceSrc(lastSource) : file ? `${file}:1` : undefined;
    if (!src) return undefined;
    const name = picked.direction?.name ? ` (${picked.direction.name})` : "";
    return core.addNote(session, {
      src,
      text: `Picked option ${picked.letter.toUpperCase()}${name}: ${text.trim()}`,
      ...(lastSource?.component ? { component: lastSource.component } : {}),
    });
  }

  async function postHandoff(body: Record<string, unknown>) {
    // The same rule the router's command check refuses with (handoff-body.ts, #12).
    const idProblem = handoffIdProblem(body);
    if (idProblem) throw new HttpError(400, idProblem);
    const id = body.id as string;
    const picked = variants.find((v) => v.id === id);
    if (!picked) throw new HttpError(404, `No live variant "${id}". Create variants first.`);
    const handoff = opts.handoff ?? core.handoff;
    const prompt = str(body, "prompt") ?? lastPrompt;
    if (!prompt.trim()) throw new HttpError(400, `"prompt" is required`);
    const beforeUrl = str(body, "beforeUrl") ?? opts.beforeUrl;
    if (!beforeUrl) throw new HttpError(400, `"beforeUrl" is required (the URL of the unmodified app)`);
    const result = await handoff({
      root: picked.worktree,
      branch: picked.branch,
      baseRef: picked.baseRef,
      beforeUrl,
      afterUrl: picked.url,
      prompt,
      notes: str(body, "notes"),
      // Element close-ups (before-element.png / after-element.png) of the selected element (#193).
      selector: str(body, "selector") ?? (lastSource ? core.srcSelector(sourceSrc(lastSource)) : undefined),
      source: lastSource,
      sourceRoot: picked.appDir,
      summary: picked.summary,
      option: picked.letter,
      // Visual only (#239): an option that changes logic is flagged "Behaviour change" in its PR.
      ...(picked.behaviourChange ? { behaviourChange: picked.behaviourChange } : {}),
    });
    // Picked branch stays; everything else (servers, worktrees, other branches) goes.
    const all = variants;
    variants = [];
    await core.cleanupVariants({ root: opts.root, variants: all, keep: picked.id });
    return { handoff: result, kept: picked.branch, ...uncommittedField(await core.countUncommittedFiles(opts.root)) };
  }

  async function postSessionHandoff(body: Record<string, unknown>) {
    const state = opts.session;
    if (!state) throw new HttpError(501, "Design sessions aren't available on this server");
    await state.ready();
    const session = state.current();
    if (!session || session.cur < 1) throw new HttpError(409, "This session has no steps yet; make an edit before handing off.");
    if (state.isBusy() || core.isEditRunning(opts.root)) {
      throw new HttpError(409, "An edit is still running. Wait for it to finish, then try again.");
    }
    // The body's rules (session-handoff-body.ts) are the router's command check's too (#12): it refuses a body here
    // in these words before the route runs. Which steps the session has is the route's alone.
    let read: SessionHandoffBody;
    try {
      read = readSessionHandoffBody(body);
    } catch (e) {
      if (e instanceof SessionHandoffBodyError) throw new HttpError(400, e.message);
      throw e;
    }
    const { exclude, notes, flowReports, prototypes } = read;
    const bad = exclude.filter((n) => n > session.cur);
    if (bad.length) throw new HttpError(400, `No step ${bad.join(", ")} in this session (steps 1..${session.cur}).`);
    // Pinned designer notes (#290): all ticked by default; `excludeNotes` lists unticked note ids.
    const skipNotes = new Set(read.excludeNotes);
    const pinnedNotes = (await core.listNotes(session)).filter((x) => !skipNotes.has(x.id));
    // A session opened from a pull request (#1668, launcher/pull-request.ts) adds to that PR's branch.
    const fromPr = await pullRequestOfBranch();
    const baseRef = fromPr?.baseBranch && !fromPr.existingPr ? fromPr.baseBranch : await sessionBaseRef();
    const preview = opts.basePreview ?? worktreePreview(opts.startDevServer);
    let before: BasePreview | undefined;
    try {
      before = await preview(opts.root, session.base);
    } catch {
      before = undefined; // No "before" preview: the handoff goes ahead and the PR says screenshots were skipped.
    }
    const afterUrl = opts.beforeUrl; // the live app: the session's current state
    const handoff = opts.sessionHandoff ?? core.handoffSession;
    const closes = core.closesIssue(await core.readTickets(opts.root), session.id);
    // Design-system site (#1509 AC 2): rebuilt from the tokens being handed off when it was built before, and the
    // hand-off links to its published snapshot when it has one.
    const designSystem = await refreshDesignSystemSite(opts.root);
    const designSystemUrl = readDesignSystemUrl(opts.root);
    const withLink = designSystemUrl ? `${notes ? `${notes}\n\n` : ""}Design system: ${designSystemUrl}` : notes;
    try {
      const result = await handoff(session, {
        baseRef,
        ...(withLink ? { notes: withLink } : {}),
        ...(pinnedNotes.length ? { pinnedNotes } : {}),
        ...(flowReports.length ? { flowReports } : {}),
        exclude,
        ...(read.commitPerStep ? { commitPerStep: true } : {}),
        ...(read.push ? { push: true } : {}),
        ...(prototypes.length ? { prototypes } : {}),
        ...(before && afterUrl ? { beforeUrl: before.url, afterUrl } : {}),
        // Tickets (#1359): a session started from an issue says `Closes #n` in its PR.
        ...(closes !== undefined ? { closes } : {}),
        ...(fromPr?.existingPr ? { existingPr: fromPr.existingPr } : {}),
      });
      if (fromPr && !fromPr.existingPr && !result.warning) {
        result.warning = "This pull request comes from a fork Inspa can't push to, so your changes went on a new branch of the repository instead.";
      }
      // Design-system site (#1509 AC 2): a published one is published again at its link, in the background.
      if (designSystemUrl) opts.afterSessionHandoff?.();
      if (read.push) {
        // Push (#1067): a branch handed off with a PR before was added to, so that PR has the changes now.
        const openPr = session.handoff?.branch === result.branch ? session.handoff.prUrl : undefined;
        if (result.pushed && openPr && !result.addedToPr) {
          delete result.compareUrl;
          Object.assign(result, { prUrl: openPr, addedToPr: openPr });
        }
        // Only a push that happened is a hand-off: a failed one leaves the card as it was.
        if (result.pushed) await core.recordHandoff(session, { branch: result.branch, prUrl: result.prUrl }).catch(() => undefined);
        return { handoff: result, kept: result.branch, ...(designSystem ? { designSystem: { ...designSystem, url: designSystemUrl } } : {}) };
      }
      // Sessions view (#1378): the session remembers its handoff (branch, PR, step), so its status
      // is read from that and the PR, never typed. A failed write only leaves the card on "Draft".
      await core.recordHandoff(session, { branch: result.branch, prUrl: result.prUrl }).catch(() => undefined);
      return { handoff: result, kept: result.branch, ...(designSystem ? { designSystem: { ...designSystem, url: designSystemUrl } } : {}) };
    } catch (e) {
      if (e instanceof core.SessionConflictError) throw new ConflictError(e.message, e.files);
      if (e instanceof core.HandoffError) throw new HttpError(400, e.message);
      throw e;
    } finally {
      await before?.stop().catch(() => undefined);
    }
  }

  /**
   * The pull request this checkout was opened for (#1668): launcher/pull-request.ts writes it in the branch's git
   * config. `existingPr` when Inspa can push onto the PR's branch; else only the branch the PR is against.
   */
  async function pullRequestOfBranch(): Promise<{ existingPr?: core.ExistingPr; baseBranch?: string } | null> {
    if (opts.baseRef) return null;
    const head = await gitOut(opts.root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (head.code !== 0 || !head.out) return null;
    const get = async (key: string) => {
      const r = await gitOut(opts.root, ["config", "--get", `branch.${head.out}.${key}`]);
      return r.code === 0 && r.out ? r.out : undefined;
    };
    const url = await get("inspaPullRequest");
    const pushTo = await get("inspaPushTo");
    if (!url || !pushTo) return null;
    const branch = await get("inspaPushBranch");
    const baseBranch = await get("inspaBaseBranch");
    const pushable = pushTo === "origin" || /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\.git$/.test(pushTo);
    if (pushable && branch && !branch.startsWith("-")) return { existingPr: { url, pushTo, branch }, ...(baseBranch ? { baseBranch } : {}) };
    return baseBranch ? { baseBranch } : {};
  }

  /** The base branch a session handoff targets: `opts.baseRef`, else the checked-out branch, else `main`. */
  async function sessionBaseRef(): Promise<string> {
    if (opts.baseRef) return opts.baseRef;
    const head = await gitOut(opts.root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    return head.code === 0 && head.out ? head.out : "main";
  }

  /** GET /api/session/check?exclude=1,3 (#452): the PR body's design check for the ticked steps. */
  async function getSessionCheck(query: URLSearchParams) {
    const state = opts.session;
    if (!state) throw new HttpError(501, "Design sessions aren't available on this server");
    await state.ready();
    const session = state.current();
    if (!session || session.cur < 1) throw new HttpError(409, "This session has no steps yet; make an edit before handing off.");
    const raw = (query.get("exclude") ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    if (raw.some((x) => !/^\d+$/.test(x) || Number(x) < 1 || Number(x) > session.cur))
      throw new HttpError(400, `exclude lists steps 1..${session.cur} (comma-separated).`);
    let check: core.DesignCheck;
    try {
      check = await core.sessionDesignCheck(session, { baseRef: await sessionBaseRef(), exclude: raw.map(Number) });
    } catch (e) {
      if (e instanceof core.SessionConflictError) throw new ConflictError(e.message, e.files);
      if (e instanceof core.HandoffError) throw new HttpError(400, e.message);
      throw e;
    }
    // DX-15 (#1602): the explore picks the ticked steps make real, as the PR body's Explored section says them.
    const picks = await sessionExplored(session, raw.map(Number));
    const explored = picks.length ? { explored: picks } : {};
    if ("error" in check) return { check, ...explored };
    const top = await gitOut(opts.root, ["rev-parse", "--show-toplevel"]);
    const findings = await Promise.all(
      check.findings.map(async (f) => {
        const src = top.code === 0 ? await findingSrc(join(top.out, f.file), f.line) : undefined;
        return src ? { ...f, src } : f;
      }),
    );
    const contrast = await Promise.all(
      (check.contrast ?? []).map(async (f) => {
        const src = top.code === 0 ? await findingSrc(join(top.out, f.file), f.line) : undefined;
        return src ? { ...f, src } : f;
      }),
    );
    return { check: { findings, ...(contrast.length ? { contrast } : {}) }, ...explored };
  }

  /**
   * `file:line` (app-root-relative) of the JSX element a finding at `line` sits in: the nearest
   * opening tag at or above it in the working tree (what the canvas renders). CSS files and
   * files outside the app have none.
   */
  async function findingSrc(abs: string, line: number): Promise<string | undefined> {
    if (!/\.[jt]sx$/.test(abs)) return undefined;
    // `abs` is under git's resolved toplevel; resolve the app root too (macOS /var -> /private/var).
    const root = await realpath(opts.root).catch(() => opts.root);
    const rel = relative(root, abs);
    if (!rel || rel.startsWith("..")) return undefined;
    const text = await readFile(abs, "utf8").catch(() => undefined);
    if (text === undefined) return undefined;
    const lines = text.split("\n");
    for (let n = Math.min(line, lines.length); n >= 1 && n > line - 30; n--) {
      if (/<[A-Za-z]/.test(lines[n - 1]!)) return `${rel.split(sep).join("/")}:${n}`;
    }
    return undefined;
  }

  /** The public shape of the component preview: no absolute paths; close-ups as URLs. */
  function publicPreview(p: ComponentPreview | undefined) {
    if (!p) return null;
    return {
      id: p.variant.id,
      branch: p.variant.branch,
      url: p.variant.url,
      component: p.component,
      ...(p.components ? { components: p.components } : {}),
      ...(p.file ? { file: p.file } : {}),
      prompt: p.prompt,
      pagePath: p.pagePath,
      summary: p.variant.summary,
      changedFiles: p.variant.changedFiles,
      diffs: p.variant.diffs ?? [],
      ...(p.variant.findings ? { findings: p.variant.findings } : {}),
      outsideScope: p.variant.outsideScope ?? [],
      usages: p.usages.map((u, i) => ({
        src: u.src,
        ...(u.text ? { text: u.text } : {}),
        ...(u.before ? { before: `/api/component-preview/shot/${i}/before?v=${encodeURIComponent(p.variant.id)}` } : {}),
        ...(u.after ? { after: `/api/component-preview/shot/${i}/after?v=${encodeURIComponent(p.variant.id)}` } : {}),
      })),
      ...(p.shotsSkipped ? { shotsSkipped: p.shotsSkipped } : {}),
      ...uncommittedField(lastPreviewUncommitted, lastPreviewFrom),
    };
  }
  let lastPreviewUncommitted = 0;
  let lastPreviewFrom: "head" | "session" = "head";

  async function postPreview(body: Record<string, unknown>) {
    const prompt = str(body, "prompt", true)!;
    const context = body["selection"] !== undefined ? contextFromSelection(opts.root, body["selection"]) : (body["context"] as EditContext | undefined);
    if (!context || typeof context !== "object" || !context.target?.file || !context.target.line) {
      throw new HttpError(400, `"context.target" with file and line (or a "selection" with src) is required`);
    }
    // A ready-made context names its element as an object, which no token can come with: in a session
    // whose locations are read at run time it cannot be proven, and is refused (#1422).
    if (body["selection"] === undefined) core.refuseUnprovable(opts.root, context.target);
    const component = context.target.component;
    if (!component) throw new HttpError(400, "A component preview needs the selected component's name");
    assertAtBase(context);
    if (core.isEditRunning(opts.root)) throw new HttpError(409, "An edit is still running. Wait for it to finish.");
    const pagePath = str(body, "pagePath");
    const detailOf = (file: string, name: string): ReturnType<typeof core.componentDetail> => {
      try {
        return core.componentDetail(opts.root, `${file}#${name}`) ?? core.componentDetail(opts.root, name);
      } catch {
        return undefined;
      }
    };
    const detail = detailOf(context.target.file, component);
    // Several components (#1368): the other selected components the edit changes at their definitions,
    // each with its own usages, so the preview shows them all.
    const others = (context.also ?? [])
      .filter((a) => a.scope?.kind === "component" && !!a.target.component && a.target.component !== component)
      .map((a) => ({ name: a.target.component!, detail: detailOf(a.target.file, a.target.component!) }))
      .filter((o, i, all) => all.findIndex((x) => x.name === o.name) === i);
    const callSites = [...(detail?.callSites ?? []), ...others.flatMap((o) => o.detail?.callSites ?? [])];
    const s = opts.session?.current();
    const from = s && s.cur > 0 ? s.checkpoints[s.cur]!.sha : undefined;
    lastPreviewFrom = from ? "session" : "head";
    lastPreviewUncommitted = s && from ? (await core.handEditedFiles(s)).length : await core.countUncommittedFiles(opts.root);
    await closePreview(); // one preview at a time
    try {
      preview = await core.createComponentPreview({
        root: opts.root,
        task: { prompt, context },
        agent: agentFor("edit"),
        component,
        ...(others.length ? { alsoComponents: others.map((o) => o.name) } : {}),
        ...(detail?.file ? { file: detail.file } : {}),
        usages: callSites.map((c) => ({ src: c.src, text: c.text })),
        ...(from ? { from } : {}),
        ...(opts.startDevServer ? { startDevServer: opts.startDevServer } : {}),
        ...(opts.beforeUrl ? { beforeUrl: opts.beforeUrl } : {}),
        ...(pagePath ? { pagePath } : {}),
        ...(opts.screenshot ? { screenshot: opts.screenshot } : {}),
      });
    } catch (e) {
      throw new HttpError(500, `Couldn't preview the edit: ${e instanceof Error ? e.message : String(e)}`);
    }
    return { preview: publicPreview(preview) };
  }

  async function postPreviewKeep(body: Record<string, unknown>) {
    const hold = holdRequested(body);
    const p = preview;
    if (!p) throw new HttpError(404, "No component preview to keep. Preview an edit first.");
    if (!opts.session) throw new HttpError(501, "Design sessions aren't available on this server");
    if (core.isEditRunning(opts.root)) throw new HttpError(409, "An edit is still running. Wait for it to finish.");
    let session;
    try {
      session = await opts.session.ensure();
    } catch (e) {
      throw new HttpError(500, `Couldn't start a design session: ${e instanceof Error ? e.message : String(e)}`);
    }
    try {
      // Ask first (#142, #848) and Visual only (#239): a preview the ask-first rules stop is held for approval, not
      // kept (approve lands it). Only when the client says it can show the held answer: otherwise it is kept flagged.
      const controls = core.readAgentControls(opts.root);
      const asked = hold ? await core.optionAskFirst(opts.root, p.variant, controls) : undefined;
      if (asked?.verdict.needsApproval) {
        const needsApproval = await core.holdComponentPreview({ session, preview: p, rules: controls.approval, ...asked });
        preview = undefined;
        return { ok: true, needsApproval, session: publicSession(session) };
      }
      const step = await core.keepComponentPreview({ session, preview: p });
      preview = undefined;
      opts.history?.add(
        core.historyStep({
          prompt: p.prompt,
          ...(step.src ? { src: step.src } : {}),
          component: p.component,
          files: p.variant.changedFiles,
          summary: p.variant.summary || (step.summary ?? ""),
          diffs: p.variant.diffs,
        }),
      );
      return { ok: true, step: { n: session.cur, kind: step.kind, prompt: step.prompt, summary: step.summary }, session: publicSession(session) };
    } catch (e) {
      if (e instanceof core.SessionConflictError) throw new ConflictError(e.message, e.files);
      throw e;
    }
  }

  async function postPreviewDiscard() {
    await closePreview();
    return { ok: true };
  }

  /** GET /api/component-preview/shot/<i>/<before|after>: one close-up of the live preview. */
  async function sendShot(path: string, res: ServerResponse): Promise<void> {
    const m = /^\/api\/component-preview\/shot\/(\d+)\/(before|after)$/.exec(path);
    const u = m && preview ? preview.usages[Number(m[1])] : undefined;
    const file = u ? (m![2] === "before" ? u.before : u.after) : undefined;
    const png = file ? await readFile(file).catch(() => null) : null;
    if (!png) return send(res, 404, { error: "No such close-up" });
    res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
    res.end(png);
  }

  /** Every request runs in an edit-request context: selection tokens, the one resolver, one 409 (./source-rev.ts). */
  const handle = inEditRequest(handleRoutes);

  async function handleRoutes(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (opts.session?.handle(req, res)) return true;
    if (path === "/api/compare-main") {
      try {
        await handleCompare(req, res);
      } catch (e) {
        send(res, e instanceof HttpError ? e.status : 500, { error: e instanceof Error ? e.message : String(e) });
      }
      return true;
    }
    if (path.startsWith("/api/component-preview/shot/") && (req.method === "GET" || req.method === "HEAD")) {
      await sendShot(path, res);
      return true;
    }
    if (path === "/api/session/check") {
      try {
        if (req.method !== "GET") throw new HttpError(405, "Use GET");
        send(res, 200, await getSessionCheck(new URL(req.url ?? "/", "http://x").searchParams));
      } catch (e) {
        if (e instanceof ConflictError) send(res, 409, { ok: false, reason: "conflict", error: e.message, files: e.files });
        else send(res, e instanceof HttpError ? e.status : 500, { error: e instanceof Error ? e.message : String(e) });
      }
      return true;
    }
    const handlers: Record<string, (body: Record<string, unknown>) => Promise<unknown>> = {
      "/api/session/handoff": postSessionHandoff,
      "/api/variants": postVariants,
      "/api/variants/plan": postPlan,
      "/api/edit-plan": postEditPlan,
      "/api/variants/continue": postContinue,
      "/api/variants/regenerate": postRegenerate,
      "/api/variants/combine": postCombine,
      "/api/variants/keep-all": postKeepAll,
      "/api/handoff": postHandoff,
      "/api/component-preview": postPreview,
      "/api/component-preview/keep": postPreviewKeep,
      "/api/component-preview/discard": postPreviewDiscard,
    };
    const handler = Object.hasOwn(handlers, path) ? handlers[path] : undefined;
    if (!handler) return false;
    try {
      if (path === "/api/variants" && req.method === "GET") {
        send(res, 200, {
          variants: variants.map(publicVariant),
          plan: publicPlan(lastPlan),
          ...uncommittedField(variants.length ? lastUncommitted : 0, lastFrom),
          ...(variants.length ? await optionSetField() : {}),
        });
        return true;
      }
      if (path === "/api/component-preview" && req.method === "GET") {
        send(res, 200, { preview: publicPreview(preview) });
        return true;
      }
      if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
      if (path === "/api/variants/regenerate") {
        send(res, 200, await postRegenerate(await readJson(req)));
        return true;
      }
      if (regenerating.size && ["/api/variants", "/api/variants/continue", "/api/variants/combine", "/api/handoff"].includes(path)) {
        const letters = variants.filter((v) => regenerating.has(v.id)).map((v) => v.letter.toUpperCase());
        throw new HttpError(409, `Option ${letters.join(", ") || "…"} is still regenerating. Wait for it to finish.`);
      }
      if (busy) throw new HttpError(409, "Another variants or handoff request is still running");
      busy = true;
      try {
        const body = await readJson(req);
        send(res, 200, await handler(body));
      } finally {
        busy = false;
      }
    } catch (e) {
      if (e instanceof ConflictError) {
        send(res, 409, { ok: false, reason: "conflict", error: e.message, files: e.files });
        return true;
      }
      const status = e instanceof HttpError ? e.status : 500;
      send(res, status, { error: e instanceof Error ? e.message : String(e) });
    }
    return true;
  }

  return { handle, current: () => variants, compareBase: () => compareBase.current(), preview: () => preview, close };
}
