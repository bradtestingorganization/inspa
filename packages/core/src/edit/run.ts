/**
 * runEdit: one "point and prompt" edit job.
 *   selection + prompt → context → agent → files changed
 * streamed as typed `EditEvent`s (see ./events.ts).
 *
 * The job starts as soon as `runEdit` is called (events are buffered), so a
 * server can start it and stream it later. Only one job runs per root.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { type SourceLocation } from "../index.js";
import { resolveInside } from "@inspa/agents";
import { AgentError, type AgentErrorKind, type RunSandbox } from "@inspa/agents";
import type {
  AgentAdapter,
  AgentEvent,
  AgentMark,
  AlsoTarget,
  DesignerAnswer,
  DrawnMark,
  EditContext,
  EditHistoryStep,
  EditImage,
  EditResult,
  EditTask,
} from "@inspa/agents";
import type { CheckFinding, CheckResult, DrawingAnswer, StepCheck } from "@inspa/protocol";
import { checkLine, checkStep, looksOnly, retryNote, stepCheck, type CheckPassOptions, type CheckStepInput } from "./check-pass.js";
import { writeAsset } from "../assets.js";
import { bringDesigns, type BroughtDesign } from "../figma/bring.js";
import type { ApprovedPlan } from "../edit-plan.js";
import { sessionPrimer } from "../agent/primer.js";
import { tokenAgentNote, writeToken, type NewToken } from "../tokens-write.js";
import { buildContext as buildElementContext, countUsages, loadConfig, toEditContext } from "../context.js";
import { buildFileDiff, captureBaseline, fileContents, fileDiffs, headBaseline, type DiffBaseline, type FileDiff } from "./diff.js";
import { addedDependencies, askFirst, askFirstNote, touchedLocks, type ChangedFile, type StepChangeSet } from "../guardrails/ask-first.js";
import { changedParts, partsToAsk } from "../guardrails/shared-parts.js";
import { holdRun, type HeldRunInfo } from "./held-runs.js";
import { checkNextClientBoundary } from "../guardrails/nextClientBoundary.js";
import { CHECKED_EXTENSIONS, checkDiff, type Finding } from "../guardrails/offSystem.js";
import { checkRebuilt, componentsWithSource, sortFindings, type RebuiltComponent } from "../guardrails/rebuilt.js";
import { applyHouseRules, readHouseRules } from "../rules.js";
import { contextForRun } from "../context-files.js";
import { applyLeash, describeControls, lockedAmong, readAgentControls, type RunLeash } from "../controls.js";
import { applyRules, checkRulesFor } from "../guardrails/rules.js";
import { typeCheck } from "./check-types.js";
import { detectTailwind, tailwindTokens } from "../tailwind/theme.js";
import type { BehaviourChange } from "../guardrails/visual-only.js";
import { behaviourChangeOf } from "./behaviour.js";
import { diffSnapshots, snapshotTree, type TreeSnapshot } from "./git.js";
import { alsoChangedNote, findMoved, LandingGuard, LandingStartError, refusedMessage, type LandingSplit, type UndoReport } from "./landing.js";
import { heldEditStepFiles, holdEditStep, type HeldFile } from "./held-step.js";
import { assertInDesignerScope, designerScope, outOfScope, revertOutOfScope, scopeInstructions, type ScopeRevert } from "../designer-scope.js";
import {
  isTerminalEvent,
  MAX_SELECTED,
  type EditErrorReason,
  type EditEvent,
  type EditFailureCard,
  type EditGroupResult,
  type NeedsApproval,
  type Selection,
} from "./events.js";
import {
  confineParts,
  elementScope,
  groupResults,
  groupsSummary,
  MAX_PARALLEL_GROUPS,
  partPrompt,
  planGroups,
  runParts,
  timingGroups,
  type EditGroup,
  type PartOutcome,
  type PartRun,
} from "./groups.js";
import { type ExtraServer, type LookServer, pickedSkill, sumUsage } from "@inspa/agents";
import {
  OPEN_RUN_GUEST_REFUSAL,
  openRunUnsupported,
  planOpenRun,
  planScreens,
  planTurns,
  withFirstPages,
  type OpenPlan,
  type OpenRunContext,
} from "@inspa/agents";
import { type ScreenScope, screenScopeFiles } from "@inspa/agents";
import type { EditTiming, StartDetail } from "./timing.js";
import {
  editRequests,
  isRuntimeSession,
  makeSelectionToken,
  plainLocation,
  resolveSelection,
  resolveSource,
  splitSelectionToken,
  type ResolvedSelection,
} from "../source-resolve.js";
import { MADE_REAL_DIR } from "../scene-codegen.js";

/** Input to a pluggable context builder (#7's `buildContext` fits behind this). */
export interface BuildContextInput {
  /** Absolute project root. */
  root: string;
  /** The selection's parsed `src`, with `component` filled in from the selection. */
  target: SourceLocation;
  /** The selection from the overlay, every location of it resolved (`resolveSelection`). */
  selection: ResolvedSelection<Selection>;
  /** The designer's prompt. */
  prompt: string;
}

export type BuildContextFn = (input: BuildContextInput) => EditContext | Promise<EditContext>;

export interface RunEditOptions {
  /** The job's id. Default: a new one. A change made again under the same message keeps its id. */
  id?: string;
  /** Project root (the dev server's root). Must be inside a git work tree. */
  root: string;
  selection: Selection;
  prompt: string;
  agent: AgentAdapter;
  /**
   * Defaults to `projectContext` (the context builder: surrounding source, enclosing
   * component, the project's tokens). `minimalContext` is a lighter alternative.
   */
  buildContext?: BuildContextFn;
  /** Cancel the agent if it runs longer than this many ms (timed from the agent's start). Default 5 minutes; 0 disables. */
  timeoutMs?: number;
  /** Cancels the job. */
  signal?: AbortSignal;
  /**
   * After cancelling, how long to wait for the agent to stop before reporting
   * the error and freeing the root. Default 2000 ms.
   */
  cancelGraceMs?: number;
  /**
   * CM-3e (#1009): this run's leash over the project's `.inspa/controls.json` (Visual only, Ask first's `maxFiles`), for
   * this run only: the agent's prompt and the hold before it lands follow it. Nothing is written to disk.
   */
  leash?: RunLeash;
  /** Variant index/count, passed through to the agent (used by the variants flow). */
  variant?: number;
  variantCount?: number;
  /** Chain editing (#207): the session's earlier steps, newest first and already capped. */
  history?: EditHistoryStep[];
  /**
   * Follow up on a run (#197): the run this edit follows (`planFollowUp`'s `parentRunId`); `history` is then the
   * plan's. A warm Claude session that ran the parent continues its conversation instead of resending it.
   */
  followsRun?: string;
  /** The chat the request is in (`EditTask.chat`). */
  chat?: string;
  /** Reference images (#269), passed to the agent with the prompt. */
  images?: EditImage[];
  /** Plan first (#736): the plan the designer approved, carried out by this one edit. */
  plan?: ApprovedPlan;
  /**
   * Asset drop (#296): a file to add to the project for this edit (see assets.ts,
   * `prepareAsset`). It is written after the "before" snapshot, so it is part of this
   * edit's changed files (and of Undo and the session step); the agent gets its path.
   */
  asset?: { path: string; bytes: Buffer; importHint: string };
  /**
   * New screen (#436): a file to create before the context is built (so `selection` can point
   * into it). Written after the "before" snapshot, so it is part of this edit's changed files.
   */
  seed?: { path: string; content: string };
  /**
   * RN-10 `fix` (#443): start from the step run `runId` held back (`refs/inspa/held-steps/<runId>`). Its files are
   * written after the "before" snapshot, as Inspa's own writes (so they are part of this edit's step and Undo), and the
   * agent is told it is fixing that step (`error`: what broke). Refused (`invalid-request`, nothing written) when no
   * step is held for the run, or a file is no longer what it was at the held step's parent. If this run fails too, those
   * files go back with the rest, so the session still never moves onto broken code. The caller drops the old ref.
   */
  fromHeldStep?: { runId: string; error?: string };
  /**
   * Make token (#409): a design token to add to the project's CSS tokens file for this
   * edit (see tokens-write.ts). Written after the "before" snapshot and before the
   * context is built, so the tokens file is part of this edit's changed files (one
   * session step, one Undo) and the agent sees the token; the agent is told to use it.
   */
  token?: NewToken;
  /** Draw on the page (#734): the designer's marks, added to the agent context as `marks`. */
  marks?: DrawnMark[];
  /**
   * Timing (#1372): when the request reached Inspa (epoch ms), so the `done` event's timing
   * counts the caller's own setup too. Default: when `runEdit` was called.
   */
  queuedAt?: number;
  /** Scoped mode (#1370): `open` forces the open task. A new screen (`seed`) always runs open. */
  mode?: "open";
  /**
   * Open run (#1133): the prompt was sent with nothing selected; `selection` is only the run's anchor (the app's entry or
   * routes file). The agent is told these screens, states its plan (streamed as the `plan` event before it edits) and
   * edits only the plan's files and their stylesheets. Fails `invalid-request` with an agent that cannot plan one.
   */
  openRun?: OpenRunContext;
  /**
   * #1582: an open run's plan is known (right after the `plan` event, before the agent edits anything). Awaited, so the
   * caller can start the step's before picture at the planned screen while the files are still untouched; a hook that
   * throws is ignored. Not called for a run that is not open.
   */
  onOpenPlan?: (plan: OpenPlan) => Promise<void> | void;
  /**
   * Screen run (#1138, SR-2): the prompt is aimed at this screen (`screenScope`). The agent is told it, a run on its page
   * is scoped to the page and its exclusive imports, and the `context` event names those files (`scope`).
   */
  screen?: ScreenScope;
  /**
   * Parallel multi-select (#1367): at most this many agent calls of one change at the same time
   * (default `MAX_PARALLEL_GROUPS`). `1` runs a multi-select as one call, as before #1367.
   */
  parallel?: number;
  /**
   * #1595: called before `done` when someone else changed files while the agent ran, so the caller
   * can record their change as its own step before the edit's (`checkpointAs`). Without it, a
   * step made from the tree holds both.
   */
  onSplit?: (split: EditSplit) => void;
  /**
   * Ask first (#142): check the finished step against the designer's ask-first rules (`approval` in
   * `.inspa/controls.json`) before it lands. A step that needs approval is held on `refs/inspa/runs/<jobId>`, its
   * files go back to how they were, and `done` carries `needsApproval`. `step` is kept with it, for the caller to
   * record as the session step once it is approved (`landHeldRun`). Unset: no check, the step lands as before.
   */
  askFirst?: {
    step?: Record<string, unknown>;
    /** What it was picked on, for a change to a part other places use too: held, unless `said` is "all". Unset: not looked at. */
    reach?: { said?: "here" | "all"; route?: string; element: boolean };
  };
  /**
   * The check pass (#444, master doc › E15 › RN-11, RN-12): look at the finished step before it lands (off-token
   * values, contrast, and the renderer's and critics' findings when given) and score it. On a blocking finding the
   * agent is sent back once with the findings, in the same step; the second result lands either way, marked when it
   * still fails. `done` carries the result as `check`. `true` is the check with no renderer or critics. Unset: off.
   * A multi-file multi-selection (parallel calls) is looked at as one step; each call whose file holds a blocking
   * finding is sent back once with its own findings, the calls again at the same time.
   */
  checkPass?: CheckPassOptions | true;
  /**
   * Guest runs (#198, #240): `"guest"` runs every agent call of this edit in the guest sandbox (edit tools only, no
   * shell, network or env, secret files denied). An adapter that can't honour it throws `SandboxUnavailable` before it
   * starts. Unset: the host's own run, unsandboxed.
   */
  sandbox?: RunSandbox;
  /** Inspa's MCP server for the app open in `root`: every agent call of this edit gets its looking tools. Unset: none. */
  look?: LookServer;
  /** The MCP servers the person added to the chat, for every agent call of this edit. Unset: none. */
  servers?: readonly ExtraServer[];
  /**
   * RN-6: how the agent's `ask_designer` reaches the designer. While a question waits the run is parked: it does not
   * hold the root, so another edit may start, and it takes the root again when the answer comes (RN-7 is what
   * the caller makes of an element that changed meanwhile).
   */
  ask?: (question: { text: string; quickAnswers?: string[]; target?: string }) => Promise<string>;
  /**
   * RN-10 one fix (#443, master doc › E11 › RN-10: "The agent tries one fix itself first"): when the agent's step throws,
   * send it back once with the error, on the files as it left them, in the same step, before any failure shows. The fix
   * lands like any step; a fix that fails too holds both back with `failure.triedFix: true` and the fix's error. Not for an
   * agent that could not run (its error carries a hint) nor a cancelled run; a parallel multi-select is not retried.
   * After a fix the check pass looks but does not send it back again. Unset: the first failure is the failure.
   */
  oneFix?: boolean;
}

/**
 * #1595: files changed under an accepted edit by someone else (an editor save while the agent
 * ran). The edit's own files and diff leave that out; this is what is needed to record it apart.
 */
export interface EditSplit {
  /** Root-relative file of the edit → what it held without the agent's change (null: it did not exist). */
  before: Map<string, string | null>;
  /** Root-relative file someone changed again after the agent's last write → what it held right after that write. */
  after: Map<string, string>;
}

/** The person an Ask first `step` names in its `author` (a guest's run, #198), as `{ person }`, or nothing. */
function heldPerson(step: Record<string, unknown> | undefined): { person?: string } {
  const author = step?.["author"];
  const person = author && typeof author === "object" ? (author as { person?: unknown }).person : undefined;
  return typeof person === "string" && person ? { person } : {};
}

export const DEFAULT_EDIT_TIMEOUT_MS = 30 * 60_000;
/** Tool names that write a file, across providers (Claude's `Edit` / `MultiEdit` / `Write`, Cursor's `edit` / `write` / `delete`). */
const WRITE_TOOL = /^(edit|multiedit|write|delete|notebookedit)$/i;
const SURROUNDING_LINES = 15;

/** A running edit job: iterate it for events, or await `result` for the last one. */
export interface EditJob extends AsyncIterable<EditEvent> {
  readonly id: string;
  readonly root: string;
  /** Resolves with the terminal `done` or `error` event. Never rejects. */
  readonly result: Promise<Extract<EditEvent, { type: "done" | "error" }>>;
  /** Cancel the job (same as aborting `signal`). */
  cancel(reason?: string): void;
}

const running = new Map<string, string>();

/** Wraps a question so the run lets go of the root while it waits (a second edit may run) and takes it back after. */
function parked(root: string, jobId: string, ask: NonNullable<RunEditOptions["ask"]>): NonNullable<RunEditOptions["ask"]> {
  return async (q) => {
    if (running.get(root) === jobId) running.delete(root);
    try {
      return await ask(q);
    } finally {
      // shortcut: a run that wakes while another holds the root takes it over (two writers); the landing check still guards the files.
      running.set(root, jobId);
    }
  };
}

/** The `ask` of each run that has one, for an agent that can only ask through the daemon (Codex, over MCP). */
const asking = new Map<string, NonNullable<RunEditOptions["ask"]>>();

/** Ask the designer as run `jobId` does itself: the run is parked meanwhile and keeps the answer. Undefined when it isn't going. */
export function askAsRun(jobId: string, question: Parameters<NonNullable<RunEditOptions["ask"]>>[0]): Promise<string> | undefined {
  return asking.get(jobId)?.(question);
}

/** True if an edit job is running for `root`. */
export function isEditRunning(root: string): boolean {
  return running.has(resolve(root));
}

/** The `scope` part of the agent context, from the selection (undefined when it's not a shared component). */
export function scopeContext(selection: Selection, root?: string): EditContext["scope"] {
  // #1611: `src` is the usage of a component that has no source in the project. Only that use can be edited.
  const of = selection.usageOf;
  if (of && typeof of.component === "string" && of.component && selection.scope !== "component") {
    const where = of.from === "outside" ? of.definedIn : of.from === "package" ? of.package : undefined;
    return { kind: "instance", component: of.component, instance: selection.src, outside: { from: of.from, ...(where ? { where } : {}) } };
  }
  if (!selection.scope) return undefined;
  const out: NonNullable<EditContext["scope"]> = { kind: selection.scope };
  if (selection.component) out.component = selection.component;
  if (selection.scope === "instance") {
    out.instance = selection.src;
    if (selection.definition) out.definition = selection.definition;
  } else {
    out.definition = selection.src;
    if (selection.usage) out.instance = selection.usage;
  }
  if (typeof selection.uses === "number") out.uses = selection.uses;
  // A component used once (a page, mostly) can be changed itself: the agent is told so, and doesn't ask.
  else if (root && out.kind === "instance" && out.definition && /^[A-Z]\w*$/.test(out.component ?? "")) out.uses = countUsages(root, out.component!);
  return out;
}

/**
 * The check pass's retry (#444) is built from the selection, so it must point at the selected element as the agent's
 * first write left it. When that write moved it (a line added above it), `target` and the selection's `src` are moved
 * to where it now is ({@link findMoved}). A src that came with a selection token (its own, or carried by the edit
 * request) gets one for the new text, as the server makes after its own edit: the first write made the old one stale.
 * Unchanged when the element cannot be told apart, or when it did not move and has no token.
 */
export function movedSelection<S extends { src: string }>(
  target: SourceLocation,
  selection: S,
  before: string | null | undefined,
  now: string | null | undefined,
): { target: SourceLocation; selection: S } {
  const same = { target, selection };
  if (typeof before !== "string" || typeof now !== "string" || before === now) return same;
  const own = splitSelectionToken(selection.src);
  const request = editRequests.getStore();
  const carried = own ? undefined : request?.tokens.get(selection.src);
  const at = findMoved(before, now, target.file, target.line, target.column);
  if (!at) return same;
  const moved = at.line !== target.line || at.column !== target.column;
  if (!moved && !own && !carried) return same;
  const loc = (own ? own.location : selection.src).replace(/:\d+(?::\d+)?$/, `:${at.line}:${at.column}`);
  // A token is bound to the file's text: the first write made the old one stale, so the place gets one for the new text.
  const token = own || carried ? makeSelectionToken(loc, now, at.line, at.column) : undefined;
  if (token === null) return same;
  if (carried && token) request!.tokens.set(loc, token);
  const src = own && token ? token : loc;
  return { target: { ...target, line: at.line, column: at.column }, selection: { ...selection, src } };
}

/** Lines of source around each extra element of a multi-selection (#257). */
const ALSO_LINES = 6;

/**
 * Multi-select (#257): the other selected elements as agent context, each with a
 * few lines of source around it. Duplicates of the primary (or of each other) are
 * dropped, and at most `MAX_SELECTED - 1` are kept. Throws on a bad `src` or a path
 * outside `root`, like the primary does.
 */
export function alsoContext(root: string, selection: ResolvedSelection<Selection>): AlsoTarget[] | undefined {
  if (!selection.also?.length) return undefined;
  const seen = new Set([selection.src]);
  const out: AlsoTarget[] = [];
  for (const a of selection.also) {
    if (out.length >= MAX_SELECTED - 1) break;
    if (seen.has(a.src)) continue;
    seen.add(a.src);
    const at = resolveSource(root, a.src);
    const target = plainLocation(at);
    if (a.component) target.component = a.component;
    if (isRuntimeSession(root)) target.rev = at.rev;
    const item: AlsoTarget = { target };
    if (a.props) item.props = a.props;
    const scope = elementScope(a); // #1368: this one is a component definition, or one call site
    if (scope) item.scope = scope;
    try {
      const lines = at.code.split(/\r?\n/);
      if (target.line <= lines.length) {
        const start = Math.max(1, target.line - ALSO_LINES);
        const end = Math.min(lines.length, target.line + ALSO_LINES);
        item.surroundingSource = lines.slice(start - 1, end).join("\n");
        item.surroundingStartLine = start;
      }
    } catch {
      // Unreadable: the agent still gets the location.
    }
    out.push(item);
  }
  return out.length ? out : undefined;
}

/** Default context: the context builder (`buildContext` + `toEditContext` from ../context.ts). */
export function projectContext(input: BuildContextInput): EditContext {
  const ctx = toEditContext(
    buildElementContext({
      root: input.root,
      src: input.selection.src,
      ...(input.target.component ? { component: input.target.component } : {}),
      ...(input.selection.props ? { props: input.selection.props } : {}),
      ...(input.prompt ? { prompt: input.prompt } : {}),
    }),
  );
  const scope = scopeContext(input.selection, input.root);
  if (scope) ctx.scope = scope;
  const styles = cleanStyles(input.selection.styles);
  if (styles) ctx.styles = styles;
  const also = alsoContext(input.root, input.selection);
  if (also) ctx.also = also;
  // Read at run time and proven: say against which text, for runs that work on a copy of the project.
  if (isRuntimeSession(input.root)) ctx.target.rev = input.selection.at.rev;
  return ctx;
}

/** Computed styles from the overlay, kept only when they are a small map of strings (#188). */
export function cleanStyles(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw).slice(0, 40)) {
    if (typeof v === "string" && /^[a-z-]{1,40}$/.test(k)) out[k] = v.slice(0, 200);
  }
  return Object.keys(out).length ? out : undefined;
}

/** Lightweight context: the target, props and the source lines around it. No tokens. */
export async function minimalContext(input: BuildContextInput): Promise<EditContext> {
  const { abs } = resolveInside(input.root, input.target.file);
  const lines = (await readFile(abs, "utf8")).split("\n");
  if (input.target.line > lines.length) {
    throw new Error(`${input.target.file} has ${lines.length} lines; line ${input.target.line} is past the end`);
  }
  const start = Math.max(1, input.target.line - SURROUNDING_LINES);
  const end = Math.min(lines.length, input.target.line + SURROUNDING_LINES);
  const ctx: EditContext = {
    target: input.target,
    surroundingSource: lines.slice(start - 1, end).join("\n"),
    surroundingStartLine: start,
  };
  if (input.selection.props) ctx.props = input.selection.props;
  const scope = scopeContext(input.selection, input.root);
  if (scope) ctx.scope = scope;
  const also = alsoContext(input.root, input.selection);
  if (also) ctx.also = also;
  // Read at run time and proven: say against which text, for runs that work on a copy of the project.
  if (isRuntimeSession(input.root)) ctx.target.rev = input.selection.at.rev;
  return ctx;
}

function summarize(ctx: EditContext): string {
  const t = ctx.target;
  const where = `${t.component ? `<${t.component}> ` : ""}${t.file}:${t.line}`;
  const parts = [where];
  if (ctx.tokens) parts.push(`${ctx.tokens.length} tokens`);
  const named = [...(ctx.mentions?.tokens ?? []).map((t) => `@${t.name.replace(/^--/, "")}`), ...(ctx.mentions?.components ?? []).map((c) => `@${c.name}`)];
  if (named.length) parts.push(`mentions ${named.join(", ")}`);
  if (ctx.props) parts.push(`${Object.keys(ctx.props).length} props`);
  if (ctx.scope) parts.push(ctx.scope.kind === "instance" ? "this instance" : "whole component");
  if (ctx.also?.length) parts.push(`+${ctx.also.length} more element${ctx.also.length === 1 ? "" : "s"}`);
  if (ctx.marks?.length) parts.push(`${ctx.marks.length} drawn mark${ctx.marks.length === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

/** The context line of a change that runs as several calls (#1367): its files, and what `summarize` says of the first. */
function summarizeParts(parts: readonly PartRun[], context: EditContext): string {
  const names = parts.map((p) => `${p.group.file.split("/").pop()}${p.group.elements > 1 ? ` (${p.group.elements} elements)` : ""}`);
  const rest = summarize({ ...context, also: [] })
    .split(" · ")
    .slice(1);
  return [`${parts.length} files at the same time: ${names.join(", ")}`, ...rest].join(" · ");
}

class EditFailure extends Error {
  constructor(
    readonly reason: EditErrorReason,
    message: string,
    /** For `agent-failed` (#1222): the classified kind and fix, when the adapter gave them. */
    readonly agent?: { kind: AgentErrorKind; hint?: string },
  ) {
    super(message);
  }
}

/** RN-10 one fix (#443): what the agent is told when it is sent back once after its step failed. */
export function oneFixNote(error: string): string {
  return [
    "Your last attempt at this change failed before it finished, with this error:",
    error.trim().slice(0, 2000) || "(no message)",
    "The files are as that attempt left them. Fix what broke and finish the change. This is the only retry.",
  ].join("\n");
}

/** `agent-failed` for an agent's error, carrying its kind and hint when it is an `AgentError` (#1222). */
function agentFailure(message: string, err: unknown): EditFailure {
  if (!(err instanceof AgentError)) return new EditFailure("agent-failed", message);
  return new EditFailure("agent-failed", message, { kind: err.kind, ...(err.hint ? { hint: err.hint } : {}) });
}

/** Minimal async queue backing the job's iterator. Supports one consumer. */
class EventQueue {
  private readonly buffer: EditEvent[] = [];
  private waiter: ((r: IteratorResult<EditEvent>) => void) | undefined;
  private closed = false;

  push(e: EditEvent): void {
    if (this.closed) return;
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = undefined;
      w({ value: e, done: false });
    } else this.buffer.push(e);
    if (isTerminalEvent(e)) this.closed = true;
  }

  next(): Promise<IteratorResult<EditEvent>> {
    const e = this.buffer.shift();
    if (e) return Promise.resolve({ value: e, done: false });
    if (this.closed) return Promise.resolve({ value: undefined, done: true });
    return new Promise((r) => (this.waiter = r));
  }
}

/**
 * Start an edit job. Never throws: every failure, including "busy", arrives as
 * an `error` event (and as `job.result`).
 */
export function runEdit(opts: RunEditOptions): EditJob {
  const id = opts.id ?? randomUUID();
  const root = resolve(opts.root);
  const queue = new EventQueue();
  const controller = new AbortController();
  let cancelReason: { reason: EditErrorReason; message: string } | undefined;
  const cancel = (reason: EditErrorReason, message: string) => {
    if (controller.signal.aborted) return;
    cancelReason = { reason, message };
    controller.abort(new EditFailure(reason, message));
  };

  const started = Date.now();
  let resolveResult!: (e: Extract<EditEvent, { type: "done" | "error" }>) => void;
  const result = new Promise<Extract<EditEvent, { type: "done" | "error" }>>((r) => (resolveResult = r));
  const emit = (e: EditEvent) => {
    if (isTerminalEvent(e)) asking.delete(id);
    if (isTerminalEvent(e) && running.get(root) === id) running.delete(root); // free the root before anyone sees "done"
    queue.push(e);
    if (isTerminalEvent(e)) resolveResult(e);
  };

  const job: EditJob = {
    id,
    root,
    result,
    cancel: (reason = "Cancelled") => cancel("cancelled", reason),
    [Symbol.asyncIterator]: () => ({ next: () => queue.next() }),
  };

  if (running.has(root)) {
    emit({
      type: "error",
      jobId: id,
      reason: "busy",
      message: `An edit is already running for ${root} (job ${running.get(root)}). Wait for it to finish or cancel it.`,
      files: [],
      durationMs: 0,
    });
    return job;
  }
  running.set(root, id);

  void execute(opts, root, id, emit, controller.signal, cancel, () => cancelReason, started).finally(() => {
    if (running.get(root) === id) running.delete(root);
  });
  return job;
}

async function execute(
  opts: RunEditOptions,
  root: string,
  jobId: string,
  emit: (e: EditEvent) => void,
  signal: AbortSignal,
  cancel: (reason: EditErrorReason, message: string) => void,
  getCancelReason: () => { reason: EditErrorReason; message: string } | undefined,
  started: number,
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_EDIT_TIMEOUT_MS;
  const grace = opts.cancelGraceMs ?? 2000;
  const onUserAbort = () => cancel("cancelled", abortMessage(opts.signal?.reason));
  if (opts.signal?.aborted) onUserAbort();
  else opts.signal?.addEventListener("abort", onUserAbort, { once: true });
  // The timeout covers the agent run only (started just before agent.run), so slow
  // git/context work on a big repo or a slow filesystem doesn't eat into it.
  let timer: ReturnType<typeof setTimeout> | undefined;

  let before: TreeSnapshot | undefined;
  let baseline: DiffBaseline | undefined;
  let guards: LandingGuard[] = [];
  const changedSoFar = async (): Promise<string[]> => {
    if (!before) return [];
    try {
      return diffSnapshots(before, await snapshotTree(root));
    } catch {
      return [];
    }
  };
  /** The Figma designs the message carries. */
  let figma: BroughtDesign | null = null;
  /** Every file an agent call said it wrote (`file-changed`), for the hold-back (RN-10). */
  const agentWrote = new Set<string>();
  /** `oneFix`: the agent's step failed and it was sent back once with the error (RN-10 `triedFix`). */
  let fixTried = false;
  /** The check pass sent the agent back once: it already tried one fix (RN-10 `triedFix`). */
  let sentBack = false;
  /** RN-10 `fix`: the held step's files this run started from (`opts.fromHeldStep`), as they were written. */
  let resumed: Map<string, HeldFile> | undefined;
  /**
   * The run started from a held step and failed: its files go back to the last good step. The landing guards were set
   * after they were written, so they would put the held (broken) text back. A file that is neither (someone saved it
   * meanwhile) is kept, never overwritten. Returns the files kept.
   */
  const putBackResumed = async (): Promise<string[]> => {
    const kept: string[] = [];
    for (const [file, { held, parent }] of resumed ?? []) {
      const abs = resolve(root, file);
      const now = await readFile(abs, "utf8").catch(() => null);
      if (now === parent) continue;
      if (now !== held) {
        kept.push(file);
        continue;
      }
      if (parent === null) await rm(abs, { force: true });
      else {
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, parent);
      }
    }
    return kept;
  };
  /**
   * RN-10 (#443): hold a failed step back. What the agent wrote is kept on `refs/inspa/held-steps/<jobId>` and put back
   * through the landing guards (so a person's save made during the run is kept, never wiped), and the files the agent
   * reported writing outside them go back to how they were before the edit. The card only when it all went back.
   */
  const holdBack = async (f: EditFailure): Promise<{ failure?: EditFailureCard; note?: string }> => {
    if (f.reason === "busy" || !guards.length || !before) {
      // A run from a held step stopped before it could be held again: the held files still go back.
      const left = await putBackResumed();
      return left.length ? { note: `${left.join(", ")} changed while it ran, so Inspa kept that change.` } : {};
    }
    const changed = await changedSoFar();
    if (!changed.length) return {};
    const was = new Map<string, string | null>();
    for (const file of changed) was.set(file, await readFile(resolve(root, file), "utf8").catch(() => null));
    const kept: UndoReport[] = [];
    // Newest guard first: a later guard (a send-back or a fix) started from the first try's text and puts that back,
    // then the first guard takes it back to how it was before the edit.
    for (const g of [...guards].reverse()) {
      g.stop();
      const put = await g.restore().catch(() => undefined);
      if (put?.kept.length) kept.push(put);
    }
    const covered = new Set(guards.flatMap((g) => g.files));
    const rest = (await changedSoFar()).filter((file) => agentWrote.has(file) && !covered.has(file) && !guards.some((g) => g.announced(file)));
    if (rest.length) {
      const r = await revertOutOfScope(root, rest, before, baseline).catch(() => ({ reverted: [], kept: rest }));
      if (r.kept.length) kept.push({ restored: [], failed: r.kept, kept: r.kept.map((file) => ({ file })), backups: [], saves: [] });
    }
    const left = await putBackResumed();
    if (left.length) kept.push({ restored: [], failed: left, kept: left.map((file) => ({ file })), backups: [], saves: [] });
    // Stopped by the person: what it had changed is taken back too, and nothing is kept to fix.
    if (f.reason === "cancelled") return kept.length ? { note: kept.map((k) => refusedMessage(k)).join(" ") } : {};
    const held = new Map<string, string | null>();
    for (const [file, text] of was) {
      const now = await readFile(resolve(root, file), "utf8").catch(() => null);
      if (now !== text) held.set(file, text);
    }
    if (!held.size) return {};
    let ref: string;
    try {
      ref = await holdEditStep(root, jobId, held);
    } catch (err) {
      return { note: `Its change was put back, but Inspa could not keep it to fix later: ${errMessage(err)}` };
    }
    if (kept.length) return { note: kept.map((k) => refusedMessage(k)).join(" ") };
    const kind = f.agent?.kind && f.agent.kind !== "other" ? f.agent.kind : undefined;
    return {
      failure: {
        step: 1,
        error: { ...(kind ? { kind } : {}), message: f.message.trim().slice(0, 2000) || "The agent's step failed." },
        triedFix: sentBack || fixTried,
        // The last good step is the one the session is on (HEAD, the held step's parent): retry runs the prompt again from it.
        choices: ["fix", "undo-step", "retry-from-last-good"],
        ref,
      },
    };
  };
  const fail = async (f: EditFailure) => {
    const { failure, note } = await holdBack(f).catch((err: unknown) => ({
      failure: undefined,
      note: `Inspa could not hold the step back: ${errMessage(err)}`,
    }));
    await figma?.dropUnused(await changedSoFar()).catch(() => undefined);
    const files = await changedSoFar();
    if (files.length) emit({ type: "files-changed", jobId, files });
    const agent = f.agent ? { agentErrorKind: f.agent.kind, ...(f.agent.hint ? { hint: f.agent.hint } : {}) } : {};
    const message = note ? `${f.message} ${note}` : f.message;
    emit({ type: "error", jobId, reason: f.reason, message, ...agent, files, ...(failure ? { failure } : {}), durationMs: Date.now() - started });
  };

  try {
    emit({
      type: "started",
      jobId,
      root,
      selection: opts.selection,
      prompt: opts.prompt,
      agent: opts.agent.name,
      at: new Date(started).toISOString(),
    });

    if (!opts.prompt.trim()) throw new EditFailure("invalid-request", "The prompt is empty");
    let target!: SourceLocation;
    let selected!: ResolvedSelection<Selection>;
    const resolveTarget = () => {
      try {
        // Every location of the selection is resolved before anything is started (#1422).
        selected = resolveSelection(root, opts.selection);
        target = plainLocation(selected.at);
        resolveInside(root, target.file);
        for (const a of opts.selection.also ?? []) resolveInside(root, resolveSource(root, a.src).file);
      } catch (err) {
        throw new EditFailure("invalid-request", `Bad selection: ${errMessage(err)}`);
      }
      if (opts.selection.component) target.component = opts.selection.component;
    };
    // A seeded run's selection is in the file it is about to create: resolved once that is there.
    if (!opts.seed) resolveTarget();
    // Designer controls (Ink v8): a locked element is never edited; the agent is told about the others and the scope.
    // CM-3e (#1009): the run's own leash, when it came with one, is over the project's controls for this run only.
    const controls = applyLeash(readAgentControls(root), opts.leash);
    // #198: locations are compared resolved (`./src/App.tsx:7` meets the lock on `src/App.tsx:7`), as guest admission does.
    const locked = !opts.seed && lockedAmong(controls, [opts.selection.src, ...(opts.selection.also ?? []).map((a) => a.src)], root);
    if (locked)
      throw new EditFailure("invalid-request", `${locked} is locked from the agent. Unlock it in Inspa (L, or the agent menu in the dock) to change it.`);

    try {
      before = await snapshotTree(root);
    } catch (err) {
      throw new EditFailure("git-failed", `${root} must be inside a git work tree: ${errMessage(err)}`);
    }
    try {
      baseline = await captureBaseline(root, before);
    } catch {
      baseline = undefined; // diffs are a nicety; never fail the edit over them
    }
    throwIfCancelled(signal);

    if (opts.seed) {
      try {
        const { abs } = resolveInside(root, opts.seed.path);
        assertInDesignerScope(root, [abs]);
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, opts.seed.content, { flag: "wx" });
      } catch (err) {
        throw new EditFailure("invalid-request", `Could not create ${opts.seed.path}: ${errMessage(err)}`);
      }
      emit({ type: "agent-output", jobId, event: { type: "file-changed", message: `Created ${opts.seed.path}`, file: opts.seed.path } });
      resolveTarget();
    }

    let prompt = opts.prompt;
    /** The selection the context is built from: with a held step, its proofs are of the held text. */
    let heldSelection: Selection = opts.selection;
    if (opts.fromHeldStep) {
      // RN-10 `fix`: start from the step that run held back, on top of the last good step it was held on.
      const { runId } = opts.fromHeldStep;
      let files: Map<string, HeldFile> | undefined;
      try {
        files = await heldEditStepFiles(root, runId);
      } catch (err) {
        throw new EditFailure("invalid-request", `Could not read the held step of run ${runId}: ${errMessage(err)}`);
      }
      if (!files?.size) throw new EditFailure("invalid-request", `Nothing of run ${runId} is held back to fix.`);
      for (const [file, { parent }] of files) {
        resolveInside(root, file);
        const now = await readFile(resolve(root, file), "utf8").catch(() => null);
        // Never write over a change made since: the held step only applies to the files it was held on.
        if (now !== parent)
          throw new EditFailure(
            "invalid-request",
            `${file} changed since run ${runId} failed, so its held step no longer applies. Retry from the last good step instead.`,
          );
        // The selection was taken on the last good step: it still names the same element in the held step only when no
        // line above it changed (the element's own lines may). Otherwise the agent would be told about another element.
        const lines = (text: string) => text.split(/\r?\n/);
        for (const at of [target, ...(opts.selection.also ?? []).map((a) => resolveSource(root, a.src))]) {
          if (resolveInside(root, at.file).rel !== file || parent === null) continue;
          const held = files.get(file)!.held;
          const above = (text: string) =>
            lines(text)
              .slice(0, at.line - 1)
              .join("\n");
          if (held === null || above(held) !== above(parent))
            throw new EditFailure(
              "invalid-request",
              `Run ${runId}'s held step moved the selected element in ${file}, so it can't be fixed from here. Retry from the last good step instead.`,
            );
        }
      }
      // RN-10 `fix`: start from the held step. The selection was resolved (and proven, #1754) on the last good step above;
      // a proof is of a file's text, so each one in a held file is made again for the held text, at the same place (no
      // line above it changed). No tag there any more: refused, as the element is not where the selection says.
      const prove = (src: string): string => {
        const token = splitSelectionToken(src);
        if (!token) return src;
        const at = resolveSource(root, src);
        const held = files.get(resolveInside(root, at.file).rel);
        if (!held || held.held === null) return src;
        const again = makeSelectionToken(token.location, held.held, at.line, at.column ?? 1);
        if (!again)
          throw new EditFailure(
            "invalid-request",
            `Run ${runId}'s held step changed the selected element, so it can't be fixed from here. Retry from the last good step instead.`,
          );
        return again;
      };
      heldSelection = {
        ...opts.selection,
        src: prove(opts.selection.src),
        ...(opts.selection.also ? { also: opts.selection.also.map((a) => ({ ...a, src: prove(a.src) })) } : {}),
      };
      resumed = files;
      for (const [file, { held }] of files) {
        const abs = resolve(root, file);
        if (held === null) await rm(abs, { force: true });
        else {
          await mkdir(dirname(abs), { recursive: true });
          await writeFile(abs, held);
        }
        emit({ type: "agent-output", jobId, event: { type: "file-changed", message: `Picked up the held step: ${file}`, file } });
      }
      const why = opts.fromHeldStep.error?.trim();
      prompt = `${prompt}\n\nThe files already hold the step that failed in the last run (it was held back, not landed). Fix that step so it works; keep what it meant to change.${why ? `\nWhat broke: ${why.slice(0, 2000)}` : ""}`;
    }
    if (opts.token) {
      try {
        const made = await writeToken(root, opts.token);
        prompt = `${prompt}\n\n${tokenAgentNote(made)}`;
        emit({
          type: "agent-output",
          jobId,
          event: { type: "file-changed", message: `Added ${made.name} to ${made.tokensFile}`, file: made.tokensFile },
        });
      } catch (err) {
        throw new EditFailure("invalid-request", `Could not add ${opts.token.name}: ${errMessage(err)}`);
      }
    }

    try {
      figma = await bringDesigns(root, opts.prompt);
    } catch (err) {
      throw new EditFailure("invalid-request", `Could not add the design's pictures: ${errMessage(err)}`);
    }
    if (figma) prompt = `${prompt}\n\n${figma.note}`;

    // Designer scope (#737): the agent is told which files it may change; others are put back below.
    let scope: ReturnType<typeof designerScope>;
    try {
      scope = designerScope(root);
    } catch (err) {
      throw new EditFailure("context-failed", errMessage(err));
    }
    const agentPrompt = scope ? `${prompt}\n\n${scopeInstructions(scope)}` : prompt;

    // Build from a reference image: the project's component inventory.
    const design = opts.images?.length || figma ? sessionPrimer(root) : {};
    // Parallel multi-select (#1367): elements in several files run as one agent call per file, at the
    // same time. Only a plain request is split: anything that needs the whole project (an option, a
    // plan, a drawing, reference images, a design to build from, a file Inspa adds first) stays one call.
    const splittable =
      !!opts.selection.also?.length &&
      (opts.parallel ?? MAX_PARALLEL_GROUPS) > 1 &&
      opts.variant === undefined &&
      opts.mode !== "open" &&
      !opts.seed &&
      !opts.fromHeldStep &&
      !opts.asset &&
      !opts.token &&
      !opts.plan &&
      !opts.marks?.length &&
      !opts.images?.length &&
      !Object.keys(design).length;
    const groups: EditGroup[] = splittable ? planGroups(root, opts.selection, prompt) : [];
    const parts: PartRun[] = [];
    // Saved context (context-files.ts): named in the prompt and listed on the run.
    const contextFiles = await contextForRun(root);
    // The skill picked in the composer. Not for a guest's run, which may not read the agents' folders.
    const skill = opts.sandbox ? undefined : pickedSkill(root, prompt);
    let context: EditContext;
    try {
      const build = opts.buildContext ?? projectContext;
      const contextOf = (t: SourceLocation, selection: Selection) =>
        withAbort(
          Promise.resolve(build({ root, target: t, selection: resolveSelection(root, selection === opts.selection ? heldSelection : selection), prompt })),
          signal,
        );
      for (const group of groups) {
        const t = plainLocation(resolveSource(root, group.selection.src));
        if (group.selection.component) t.component = group.selection.component;
        parts.push({ group, context: await contextOf(t, group.selection) });
      }
      context = parts[0]?.context ?? (await contextOf(target, opts.selection));
    } catch (err) {
      if (err instanceof EditFailure) throw err;
      throw new EditFailure("context-failed", `Could not build context: ${errMessage(err)}`);
    }
    if (opts.marks?.length) context.marks = opts.marks;
    if (opts.screen && !parts.length) context.screen = opts.screen;
    // A screen run (#1138): its first event names the files it may edit, for the editor's run card (SR-3).
    const screenFiles = context.screen && !opts.openRun ? screenScopeFiles(context.screen, root) : undefined;
    emit({
      type: "context",
      jobId,
      summary: `${parts.length ? summarizeParts(parts, context) : summarize(context)}${screenFiles ? ` · screen ${context.screen!.route}: ${screenFiles.join(", ")}` : ""}`,
      context,
      ...(contextFiles.length ? { used: contextFiles.map((f) => f.path) } : {}),
      ...(screenFiles ? { scope: screenFiles } : {}),
    });
    throwIfCancelled(signal);

    if (opts.asset) {
      try {
        await writeAsset(root, opts.asset);
      } catch (err) {
        throw new EditFailure("invalid-request", `Could not add ${opts.asset.path}: ${errMessage(err)}`);
      }
      emit({ type: "agent-output", jobId, event: { type: "file-changed", message: `Added ${opts.asset.path}`, file: opts.asset.path } });
    }

    // The landing check (#1592): what each selected element's file holds as the agent starts, one guard per agent call.
    // What Inspa itself wrote for this edit so far (a seed, a token, an asset): not a change under the run.
    const ownWrites = new Map<string, string | null>();
    if (opts.seed || opts.token || opts.asset || figma || resumed) {
      for (const f of await changedSoFar()) ownWrites.set(f, await readFile(resolve(root, f), "utf8").catch(() => null));
    }
    /** What files held before the agent ran, for the landing check: undefined when it is not known. */
    const beforeEdit = async (files: string[]): Promise<Map<string, string | null | undefined>> => {
      const out = new Map<string, string | null | undefined>();
      const head = await headBaseline(
        root,
        files.filter((f) => !baseline?.has(f)),
      ).catch(() => undefined);
      for (const f of files) {
        const was = baseline?.has(f) ? baseline.get(f) : head?.get(f);
        out.set(f, was === undefined || was === "too-big" ? undefined : was === null ? null : was.toString("utf8"));
      }
      return out;
    };
    /** The same as the agent found them: with what Inspa wrote first. */
    const baseOf = async (files: string[]): Promise<Map<string, string | null | undefined>> => {
      const out = await beforeEdit(files.filter((f) => !ownWrites.has(f)));
      for (const f of files) if (ownWrites.has(f)) out.set(f, ownWrites.get(f));
      return out;
    };
    try {
      guards = (parts.length ? parts.map((p) => p.context) : [context]).map((c) => new LandingGuard(root, [c]));
    } catch (err) {
      if (err instanceof LandingStartError) throw new EditFailure("context-failed", err.message);
      throw err;
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => cancel("timeout", `The agent did not finish within ${formatMs(timeoutMs)}`), timeoutMs);
    }
    // House rules (#1380): `.inspa/rules.md` goes into the prompt and filters the Design Check below.
    const houseRules = readHouseRules(root);
    // The check pass (#444): on when the caller asks for it, with #455's critics and the type check (#1143, QH-1) unless
    // the caller names its own (`[]`: none).
    const asked: CheckPassOptions | undefined = opts.checkPass === true ? {} : opts.checkPass || undefined;
    const checkPass: CheckPassOptions | undefined =
      asked && !asked.critics ? { ...asked, critics: [typeCheck({ first: target && { root, file: target.file } })] } : asked;
    /** The check pass's failed first look, when the agent was sent back with it. */
    let firstCheck: CheckResult | undefined;
    /** What the check pass adds to the step's summary. */
    const checkNotes: string[] = [];
    /** RN-12: a Tailwind project's theme token names, read once per run on its first look (its classes count as tokens). */
    let tailwind: readonly string[] | null | undefined;
    const tailwindNames = (): readonly string[] | null => {
      if (tailwind === undefined) {
        try {
          const tw = detectTailwind(root);
          tailwind = tw ? tailwindTokens(tw.theme).map((t) => t.name) : null;
        } catch {
          tailwind = null;
        }
      }
      return tailwind;
    };
    const lookInput = (attempt: number, files: string[], found: StepFindings): CheckStepInput => {
      const tw = checkPass ? tailwindNames() : null;
      return {
        root,
        attempt,
        files,
        before: found.before,
        after: found.after,
        findings: found.findings,
        ...(context.tokens ? { tokens: context.tokens } : {}),
        components: found.components,
        ...(tw?.length ? { tailwind: tw } : {}),
        signal,
      };
    };
    /**
     * One look (`checkStep`), kept off the edit's critical path where it cannot change the outcome (#885: a render is
     * 0.4-1.2 s, and the look before the step lands is Inspa's own time):
     * - The same look twice is looked at once: a step that passed its first look and lands as it was is the same
     *   attempt, files, contents and findings, so its frames are not rendered (nor its critics asked) again.
     * - After a retry, a step whose diff still has a blocking finding lands marked whatever the page does, so its
     *   frames are not rendered again (the first look's screenshots stay on the step's check).
     */
    let lastLook: { key: string; result: CheckResult } | undefined;
    const look = async (input: CheckStepInput): Promise<CheckResult> => {
      const key = createHash("sha1")
        .update(JSON.stringify([input.attempt, input.files, input.before, input.after, input.findings]))
        .digest("hex");
      if (lastLook?.key === key) return lastLook.result;
      let options = input.options ?? {};
      if (input.attempt > 1 && options.render && !(await checkStep({ ...input, options: {} })).passed) {
        const { render: _render, ...rest } = options;
        options = rest;
      }
      const result = await checkStep({ ...input, options });
      lastLook = { key, result };
      return result;
    };
    /** One look at the step as it is now: undefined when its files could not be read (the check is advice). */
    const lookAt = async (attempt: number, files: string[], base: DiffBaseline): Promise<CheckResult | undefined> => {
      const found = await designFindings(root, files, base, context.tokens, houseRules);
      return found ? look({ ...lookInput(attempt, files, found), options: checkPass ?? {} }) : undefined;
    };
    const controlLines = describeControls(controls);
    const rulesText = [houseRules?.text ?? "", ...controlLines].join("\n").trim();
    // Timing (#1372): everything is measured from when the edit was queued.
    const queuedAt = opts.queuedAt !== undefined && opts.queuedAt <= started ? opts.queuedAt : started;
    const since = () => Date.now() - queuedAt;
    const stamps: { agentStartedMs: number; firstToolMs?: number; firstWriteMs?: number; agentReadyMs?: number; firstOutputMs?: number } = {
      agentStartedMs: since(),
    };
    /** Start, broken down (#1701): what the agent told about the start of its run. The first of each is kept. */
    const startDetail: StartDetail = {};
    const onMark = (mark: AgentMark): void => {
      if (signal.aborted) return;
      if (mark.type === "prompt") {
        if (stamps.firstToolMs !== undefined) return; // as for `ready` below
        for (const k of ["files", "images"] as const) delete startDetail[k];
        startDetail.promptChars = mark.chars;
        if (mark.files !== undefined) startDetail.files = mark.files;
        if (mark.images !== undefined) startDetail.images = mark.images;
      } else if (mark.type === "ready") {
        // Start ends at the first tool call, so a run after it (scoped, then open) is not the start. Before it,
        // the last run counts: a warm agent that failed and the fresh one that took over both ran before any tool.
        if (stamps.firstToolMs !== undefined) return;
        stamps.agentReadyMs = since();
        delete stamps.firstOutputMs;
        for (const k of ["session", "turn", "contextTokens", "cacheReadTokens"] as const) delete startDetail[k];
        if (mark.session !== undefined) startDetail.session = mark.session;
        if (mark.turn !== undefined) startDetail.turn = mark.turn;
      } else if (mark.type === "first-output") {
        if (stamps.firstToolMs !== undefined || stamps.firstOutputMs !== undefined) return;
        stamps.firstOutputMs = since();
        if (mark.contextTokens !== undefined) startDetail.contextTokens = mark.contextTokens;
        if (mark.cacheReadTokens !== undefined) startDetail.cacheReadTokens = mark.cacheReadTokens;
      } else if (mark.type === "report") {
        if (mark.requestMs !== undefined) startDetail.requestMs ??= mark.requestMs;
        if (mark.ttftMs !== undefined) startDetail.ttftMs ??= mark.ttftMs;
        if (mark.apiMs !== undefined) startDetail.apiMs ??= mark.apiMs;
        if (mark.turns !== undefined) startDetail.turns ??= mark.turns;
      }
    };
    /**
     * The check pass for a parallel multi-select (#444, #1367): one look at what the calls that landed wrote; the calls
     * whose files hold a blocking finding run again, once, at the same time. Mutates `outcomes` with what each retry
     * landed. Sets `firstCheck` when any call was sent back, so the step's last look is its second.
     */
    const retryParts = async (outcomes: PartOutcome[], otherFiles: (g: EditGroup) => string[]): Promise<void> => {
      if (!baseline) return;
      // A call that left its own files is failed (and put back) below whatever the check says: never send it back.
      // confineParts only fails calls, so running it again after the retries gives the same answer.
      confineParts(outcomes);
      const now = await changedSoFar();
      const notOurs = new Set([...splits.flatMap((x) => x.outside), ...outOfScope(scope, now)]);
      const okFiles = new Set(outcomes.flatMap((o) => (o.ok ? o.group.files : [])));
      const firstFiles = now.filter((f) => okFiles.has(f) && !notOurs.has(f));
      if (!firstFiles.length) return;
      const looked = await lookAt(1, firstFiles, baseline);
      throwIfCancelled(signal);
      if (!looked || looked.passed) return;
      /** A finding every call is given: it names no file, or a file no call that landed owns (a frame, a critic). */
      const shared = (f: CheckFinding) => !f.file || !okFiles.has(f.file);
      const blocking = looked.findings.filter((f) => f.blocking);
      const everyone = blocking.some(shared);
      const build = opts.buildContext ?? projectContext;
      const retries: Array<{ index: number; part: PartRun; guard: LandingGuard; own: CheckResult }> = [];
      for (const [index, o] of outcomes.entries()) {
        if (!o.ok || !(everyone || blocking.some((f) => f.file && o.group.files.includes(f.file)))) continue;
        // Each call is shown its own findings (and the shared ones), and its element as its first write left it.
        const own: CheckResult = { ...looked, findings: looked.findings.filter((f) => shared(f) || o.group.files.includes(f.file!)) };
        delete own.more;
        try {
          const t = plainLocation(resolveSource(root, o.group.selection.src));
          if (o.group.selection.component) t.component = o.group.selection.component;
          // Its first write may have moved its element: the retry is pointed at where it now is.
          const was = (await baseOf([t.file])).get(t.file);
          const now = await readFile(resolve(root, t.file), "utf8").catch(() => null);
          const moved = movedSelection(t, o.group.selection, was, now);
          const context = await withAbort(
            Promise.resolve(build({ root, target: moved.target, selection: resolveSelection(root, moved.selection), prompt })),
            signal,
          );
          retries.push({ index, part: { group: o.group, context }, guard: new LandingGuard(root, [context]), own });
        } catch (err) {
          throwIfCancelled(signal);
          const why = err instanceof LandingStartError ? "the element moved" : errMessage(err);
          checkNotes.push(`The check could not send ${o.group.file} back (${why}); its first result lands.`);
        }
      }
      if (!retries.length) return;
      firstCheck = looked;
      guards.push(...retries.map((r) => r.guard));
      const names = retries.map((r) => r.part.group.file).join(", ");
      emit({ type: "agent-output", jobId, event: { type: "status", message: `Check: ${checkLine(looked)}. Sending ${names} back once with the findings.` } });
      // The retries start from the calls' first writes: Inspa's own for this edit (as for a single call).
      const firstTexts = new Map<string, string | null>();
      for (const f of firstFiles) {
        const text = await readFile(resolve(root, f), "utf8").catch(() => null);
        ownWrites.set(f, text);
        firstTexts.set(f, text);
      }
      const again = runParts({
        agent: opts.agent,
        root,
        parts: retries.map((r) => r.part),
        ...(opts.parallel === undefined ? {} : { limit: opts.parallel }),
        taskFor: (part, k) => {
          const r = retries[k]!;
          const own = partPrompt(prompt, part.group, groups);
          const shots = r.own.shots;
          return {
            prompt: `${scope ? `${own}\n\n${scopeInstructions(scope)}` : own}\n\n${retryNote(r.own)}`,
            context: part.context,
            ...(rulesText ? { rules: rulesText } : {}),
            ...(skill ? { skill } : {}),
            ...(contextFiles.length ? { contextFiles } : {}),
            visualOnly: controls.visualOnly,
            ...(opts.sandbox ? { sandbox: opts.sandbox } : {}),
            ...(opts.history?.length ? { history: opts.history } : {}),
            ...(opts.chat ? { chat: opts.chat } : {}),
            part: { index: r.index, of: groups.length, otherFiles: otherFiles(part.group) },
            check: { attempt: 2, findings: r.own.findings.filter((f) => f.blocking), ...(shots ? { shots } : {}) },
          };
        },
        signal,
        since,
        isWrite: (tool) => WRITE_TOOL.test(tool),
        beforeWrite: (k, file, expect) => retries[k]?.guard.beforeWrite(file, expect),
        afterWrite: (k, file) => retries[k]?.guard.afterWrite(file),
        onGroup: (k, state, message) => {
          const g = groups[retries[k]!.index]!;
          emit({
            type: "group",
            jobId,
            index: retries[k]!.index,
            of: groups.length,
            file: g.file,
            elements: g.elements,
            state,
            ...(message ? { message } : {}),
          });
        },
        onEvent: (k, event) => {
          const r = retries[k]!;
          if (event.type === "file-changed") r.guard.wrote(event.file);
          emit({ type: "agent-output", jobId, event, group: { index: r.index, file: groups[r.index]!.file } });
        },
      });
      let redo: PartOutcome[];
      try {
        redo = await withAbort(again, signal);
      } catch (err) {
        for (const r of retries) r.guard.stop();
        await Promise.race([again.catch(() => {}), sleep(grace)]);
        throw err;
      }
      throwIfCancelled(signal);
      for (const [k, second] of redo.entries()) {
        const r = retries[k]!;
        const o = outcomes[r.index]!;
        const outside = second.reported.filter((f) => !o.group.files.includes(f));
        let why: string | undefined;
        if (!second.ok) why = `failed (${second.message ?? "the agent failed"})`;
        else if (outside.length) why = `changed ${outside.join(", ")}, outside its own file`;
        else {
          const v = await r.guard.verify(second.reported, baseOf, second.result?.announced === true);
          const left = new Set(await changedSoFar());
          if (v.refusal) why = "was refused by the landing check";
          // As for a single call: a retry that leaves nothing of the call's change is not what lands.
          else if (looksOnly(r.own) && o.group.files.some((f) => firstTexts.has(f)) && !o.group.files.some((f) => left.has(f)))
            why = "took the change out again";
          else {
            if (v.split) splits.push(v.split);
            if (v.alsoChanged) alsoChanged.push(...v.alsoChanged);
            const usage = sumUsage([o.result?.usage, second.result?.usage]);
            o.result = {
              ...second.result!,
              summary: [o.result?.summary ?? "", second.result!.summary].filter((t) => t.trim()).join("\n\nAfter the check: "),
              changedFiles: [...new Set([...(o.result?.changedFiles ?? []), ...second.result!.changedFiles])],
              ...(usage ? { usage } : {}),
            };
            o.reported = [...new Set([...o.reported, ...second.reported])].sort();
            o.finishedMs = second.finishedMs;
            continue;
          }
        }
        // The second result lands either way: here that is the call's first one, marked. What the retry wrote is put
        // back first: its own file by its guard, a file it strayed into to what it held before the retry.
        await r.guard.verify(second.reported, baseOf, false).catch(() => undefined);
        const put = await r.guard.restore();
        const stuck: string[] = put.kept.map((x) => x.file);
        for (const f of outside) {
          if (firstTexts.has(f)) {
            const text = firstTexts.get(f)!;
            try {
              if (text === null) await rm(resolve(root, f), { force: true });
              else await writeFile(resolve(root, f), text, "utf8");
            } catch {
              stuck.push(f);
            }
          } else if (before) stuck.push(...(await revertOutOfScope(root, [f], before, baseline)).kept);
          else stuck.push(f);
        }
        checkNotes.push(
          stuck.length
            ? `The retry of ${o.group.file} after the check ${why}, and not all of it could be put back (${stuck.join(", ")}); undo this step to restore ${stuck.length === 1 ? "it" : "them"}.`
            : `The retry of ${o.group.file} after the check ${why}; its first result lands.`,
        );
      }
    };
    let agentResult: Pick<EditResult, "summary" | "headline" | "usage" | "mode" | "widened" | "warm">;
    /** Parallel multi-select (#1367): what each call did; undefined for an edit that ran as one call. */
    let outcomes: PartOutcome[] | undefined;
    /** The landing check (#1592): files of a refused call that are already back as they were before the agent wrote them. */
    const undone = new Set<string>();
    /** The landing check (#1592): what changed under an accepted call that is not the agent's. */
    const splits: LandingSplit[] = [];
    /** The landing check (#1592): selected files an agent that cannot announce its writes also changed outside the selection. */
    const alsoChanged: string[] = [];
    if (parts.length) {
      const otherFiles = (g: EditGroup) => groups.filter((o) => o !== g).map((o) => o.file);
      groups.forEach((g, index) => emit({ type: "group", jobId, index, of: groups.length, file: g.file, elements: g.elements, state: "queued" }));
      const all = runParts({
        agent: opts.agent,
        root,
        parts,
        ...(opts.parallel === undefined ? {} : { limit: opts.parallel }),
        taskFor: (part, index) => {
          const own = partPrompt(prompt, part.group, groups);
          return {
            prompt: scope ? `${own}\n\n${scopeInstructions(scope)}` : own,
            context: part.context,
            ...(rulesText ? { rules: rulesText } : {}),
            ...(skill ? { skill } : {}),
            ...(contextFiles.length ? { contextFiles } : {}),
            visualOnly: controls.visualOnly,
            ...(opts.sandbox ? { sandbox: opts.sandbox } : {}),
            ...(opts.history?.length ? { history: opts.history } : {}),
            ...(opts.chat ? { chat: opts.chat } : {}),
            part: { index, of: parts.length, otherFiles: otherFiles(part.group) },
          };
        },
        signal,
        since,
        isWrite: (tool) => WRITE_TOOL.test(tool),
        beforeWrite: (index, file, expect) => guards[index]?.beforeWrite(file, expect),
        afterWrite: (index, file) => guards[index]?.afterWrite(file),
        onGroup: (index, state, message) => {
          const g = groups[index]!;
          emit({ type: "group", jobId, index, of: groups.length, file: g.file, elements: g.elements, state, ...(message ? { message } : {}) });
        },
        onEvent: (index, event) => {
          if (event.type === "file-changed") {
            agentWrote.add(event.file);
            guards[index]?.wrote(event.file);
          }
          emit({ type: "agent-output", jobId, event, group: { index, file: groups[index]!.file } });
        },
      });
      try {
        outcomes = await withAbort(all, signal);
      } catch (err) {
        // Give well-behaved agents a moment to stop before we report and free the root.
        await Promise.race([all.catch(() => {}), sleep(grace)]);
        throw err;
      }
      throwIfCancelled(signal);
      // The landing check (#1592): a call whose change is not on its own elements fails, and its change is undone.
      for (const [index, o] of outcomes.entries()) {
        if (!o.ok) {
          guards[index]!.stop();
          continue;
        }
        const verdict = await guards[index]!.verify(o.reported, baseOf, o.result?.announced === true);
        if (verdict.split) splits.push(verdict.split);
        if (verdict.alsoChanged) alsoChanged.push(...verdict.alsoChanged);
        if (!verdict.refusal) continue;
        const g = groups[index]!;
        const put = await guards[index]!.restore();
        // A file that could not be put back is not reverted to before the edit either: that would take the
        // other save out too. It is left as it is, and the designer is told so and where the save is kept (#1761).
        for (const f of [...put.restored, ...put.failed]) undone.add(f);
        // What is still different in them is someone else's save, not this edit's.
        splits.push({ before: new Map(), after: new Map(), outside: put.restored });
        const message = refusedMessage(put);
        o.ok = false;
        o.message = message;
        o.error = new Error(message);
        emit({ type: "group", jobId, index, of: groups.length, file: g.file, elements: g.elements, state: "failed", message });
      }
      // The check pass (#444): the calls' work is looked at as one step. Each call whose file holds a blocking finding
      // (every call, for a finding that names no file) is sent back once, the calls again at the same time, each with
      // its own findings. A retry that fails, is refused or leaves its file is put back: that call's first result lands.
      if (checkPass && checkPass.retry !== false && baseline) await retryParts(outcomes, otherFiles);
      const results = outcomes.map((o) => o.result);
      const min = (xs: Array<number | undefined>) => {
        const ns = xs.filter((x): x is number => x !== undefined);
        return ns.length ? Math.min(...ns) : undefined;
      };
      stamps.agentStartedMs = min(outcomes.map((o) => o.startedMs)) ?? stamps.agentStartedMs;
      const firstTool = min(outcomes.map((o) => o.firstToolMs));
      const firstWrite = min(outcomes.map((o) => o.firstWriteMs));
      if (firstTool !== undefined) stamps.firstToolMs = firstTool;
      if (firstWrite !== undefined) stamps.firstWriteMs = firstWrite;
      const usage = sumUsage(results.map((r) => r?.usage));
      agentResult = {
        summary: "", // written below, once each call has been held to its own files
        ...(usage ? { usage } : {}),
        mode: results.every((r) => !r || r.mode === "scoped") ? "scoped" : "open",
        ...(results.some((r) => r?.warm) ? { warm: true } : {}),
      };
    } else {
      const wrote = new Set<string>();
      let task: EditTask = {
        prompt: agentPrompt,
        context,
        ...(rulesText ? { rules: rulesText } : {}),
        ...(skill ? { skill } : {}),
        ...(contextFiles.length ? { contextFiles } : {}),
        visualOnly: controls.visualOnly,
        ...(opts.sandbox ? { sandbox: opts.sandbox } : {}),
        ...(opts.variant === undefined ? {} : { variant: opts.variant }),
        ...(opts.variantCount === undefined ? {} : { variantCount: opts.variantCount }),
        ...(opts.history?.length ? { history: opts.history } : {}),
        ...(opts.followsRun ? { followsRun: opts.followsRun } : {}),
        ...(opts.chat ? { chat: opts.chat } : {}),
        ...(opts.images?.length ? { images: opts.images } : {}),
        ...(opts.plan ? { plan: opts.plan } : {}),
        ...(opts.asset ? { asset: { path: opts.asset.path, importHint: opts.asset.importHint } } : {}),
        ...design,
        // Scoped mode (#1370): a new screen is built from the whole project, never scoped to its seed file.
        ...(opts.mode === "open" || opts.seed || figma ? { mode: "open" as const } : {}),
        ...(opts.openRun ? { openRun: opts.openRun } : {}),
      };
      /**
       * RN-6 (#1201): what the designer answered during this run, in the order asked. The check pass's retry and the one
       * fix are fresh agent calls, so they are given these (`task.answers`) and are not to ask the same question again.
       */
      const answers: DesignerAnswer[] = [];
      const ask = opts.ask ? parked(root, jobId, opts.ask) : undefined;
      const recordedAsk: RunEditOptions["ask"] = ask
        ? async (q) => {
            const answer = await ask(q);
            answers.push({ question: q.text, answer });
            return answer;
          }
        : undefined;
      if (recordedAsk) asking.set(jobId, recordedAsk);
      /** The task again for a fresh call later in this run: with the designer's answers so far (#1201). */
      const withAnswers = (t: EditTask): EditTask => (answers.length ? { ...t, answers: [...answers] } : t);
      /** How one agent call is run: its landing guard, and the set its writes go into. */
      const runOptions = (guard: LandingGuard, into: Set<string>) => ({
        cwd: root,
        signal,
        runId: jobId,
        ...(recordedAsk ? { ask: recordedAsk } : {}),
        ...(opts.look ? { look: opts.look } : {}),
        ...(opts.servers?.length ? { servers: opts.servers } : {}),
        beforeWrite: guard.beforeWrite,
        afterWrite: guard.afterWrite,
        onMark,
        onEvent: (event: AgentEvent) => {
          if (signal.aborted) return;
          if (event.type === "file-changed") {
            into.add(event.file);
            agentWrote.add(event.file);
            guard.wrote(event.file);
          }
          if (event.type === "tool" || event.type === "file-changed") stamps.firstToolMs ??= since();
          // The first write: the agent asked for a write tool, or (providers that only report it) a file changed.
          if (event.type === "file-changed" || (event.type === "tool" && WRITE_TOOL.test(event.tool))) stamps.firstWriteMs ??= since();
          emit({ type: "agent-output", jobId, event });
        },
      });
      /**
       * A retry that failed part-way (#444): put back what it wrote, so the first result is what lands. The guard puts back
       * the selected elements' files and the files the agent announced; a file it only reported goes back to the first
       * result's text, or to what it held before the edit. `clean`: nothing of the retry is left.
       */
      const putBackRetry = async (guard: LandingGuard, rewrote: ReadonlySet<string>, firstTexts: ReadonlyMap<string, string | null>) => {
        await guard.verify(rewrote, baseOf, false).catch(() => undefined); // says which texts were the agent's
        const undo = await guard.restore();
        let wrote = undo.backups.length > 0;
        const stuck: string[] = [];
        const covered = new Set(guard.files);
        for (const f of rewrote) {
          if (covered.has(f) || guard.announced(f)) continue;
          if (firstTexts.has(f)) {
            const abs = resolve(root, f);
            const text = firstTexts.get(f)!;
            if ((await readFile(abs, "utf8").catch(() => null)) === text) continue;
            try {
              if (text === null) await rm(abs, { force: true });
              else await writeFile(abs, text, "utf8");
              wrote = true;
            } catch {
              stuck.push(f);
            }
          } else if (before) {
            const r = await revertOutOfScope(root, [f], before, baseline);
            if (r.reverted.length) wrote = true;
            stuck.push(...r.kept);
          } else stuck.push(f);
        }
        const stuckNote = stuck.length ? `Could not put back ${stuck.join(", ")}; undo this step to restore ${stuck.length === 1 ? "it" : "them"}.` : "";
        const message = [undo.kept.length ? refusedMessage(undo) : "", stuckNote].filter(Boolean).join(" ");
        return { clean: !undo.kept.length && !stuck.length, wrote, message };
      };
      /**
       * RN-10 one fix (#443, master doc › E11 › RN-10 "The agent tries one fix itself first"): the first try threw, so the
       * agent is sent back once with the error, on the files as that try left them, in the same step. Its own guard, from a
       * fresh context. `undefined`: the fix could not start (the element moved); the first failure stands. A fix that
       * throws ends the edit with the fix's error, and the hold-back puts both tries back (`triedFix: true`).
       */
      const tryOneFix = async (error: string, wrote: Set<string>): Promise<{ result: EditResult; guard: LandingGuard } | undefined> => {
        let guard: LandingGuard;
        let fixContext: EditContext;
        try {
          const build = opts.buildContext ?? projectContext;
          fixContext = await withAbort(Promise.resolve(build({ root, target, selection: resolveSelection(root, opts.selection), prompt })), signal);
          if (opts.marks?.length) fixContext.marks = opts.marks;
          guard = new LandingGuard(root, [fixContext]);
        } catch {
          throwIfCancelled(signal);
          return undefined;
        }
        guards.push(guard);
        fixTried = true;
        emit({ type: "agent-output", jobId, event: { type: "status", message: "The step failed. The agent tries one fix itself." } });
        // The fix starts from what the first try wrote: Inspa's own for this edit, never someone else's save.
        for (const f of await changedSoFar()) {
          if (wrote.has(f) || agentWrote.has(f)) ownWrites.set(f, await readFile(resolve(root, f), "utf8").catch(() => null));
        }
        const fixTask: EditTask = withAnswers({ ...task, prompt: `${agentPrompt}\n\n${oneFixNote(error)}`, context: fixContext });
        const fixRun = opts.agent.run(fixTask, runOptions(guard, wrote));
        try {
          return { result: await withAbort(fixRun, signal), guard };
        } catch (err) {
          guard.stop();
          if (err instanceof EditFailure) {
            await Promise.race([fixRun.catch(() => {}), sleep(grace)]);
            throw err;
          }
          const c = getCancelReason();
          if (c) throw new EditFailure(c.reason, c.message);
          throw agentFailure(`The ${opts.agent.name} agent's fix failed too: ${errMessage(err)}`, err);
        }
      };
      /** The request was about the drawing in it: the answer is a new drawing, and no file changes. */
      let drew = undefined as DrawingAnswer | undefined;
      if (task.openRun) {
        // Open run (#1133): the plan first, as the run's first step; the edit is then scoped to its files.
        // A guest's run is sandboxed (#240); its planning turn is not yet, so a guest selects what to change (OP-5).
        if (task.sandbox) throw new EditFailure("invalid-request", OPEN_RUN_GUEST_REFUSAL);
        const planOpen = opts.agent.planOpen?.bind(opts.agent);
        if (!planOpen) throw new EditFailure("invalid-request", openRunUnsupported(opts.agent.name));
        const planning = task;
        try {
          const planned = await withAbort(
            planOpenRun(
              planning,
              // Read-only, and quiet: the plan is the run's first event (the editor's contract), not the reads before it.
              (prompt) => planOpen(planning, prompt, { ...runOptions(guards[0]!, wrote), onEvent: undefined, ...planTurns(planning) }),
              (plan) => emit({ type: "plan", jobId, screens: planScreens(plan), items: plan.items }),
              (drawing) => {
                drew = drawing;
                emit({ type: "drawing", jobId, drawing });
              },
            ),
            signal,
          );
          if (planned) task = planned;
        } catch (err) {
          if (err instanceof EditFailure) throw err;
          const c = getCancelReason();
          if (c) throw new EditFailure(c.reason, c.message);
          throw agentFailure(errMessage(err), err);
        }
        // #1582: the caller's before picture of the planned screen, taken while the plan step has changed nothing.
        const plan = task.openRun?.plan;
        if (plan && opts.onOpenPlan) {
          const hook = opts.onOpenPlan;
          try {
            await withAbort(
              Promise.resolve()
                .then(() => hook(plan))
                .catch(() => undefined),
              signal,
            );
          } catch (err) {
            const c = getCancelReason();
            if (c) throw new EditFailure(c.reason, c.message);
            throw err;
          }
        }
      }
      const agentRun = drew ? Promise.resolve(drawnResult(drew)) : opts.agent.run(task, runOptions(guards[0]!, wrote));
      let ran: EditResult;
      /** RN-10 one fix (#443): the guard the fix ran under, when the agent's first try failed and the fix worked. */
      let fixGuard: LandingGuard | undefined;
      try {
        ran = await withAbort(agentRun, signal);
        agentResult = ran;
      } catch (err) {
        guards[0]!.stop();
        if (err instanceof EditFailure) {
          // Give a well-behaved agent a moment to stop before we report and free the root.
          await Promise.race([agentRun.catch(() => {}), sleep(grace)]);
          throw err;
        }
        const c = getCancelReason();
        if (c) throw new EditFailure(c.reason, c.message);
        const first = agentFailure(`The ${opts.agent.name} agent failed: ${errMessage(err)}`, err);
        // An agent that could not run at all (it says how to fix that: a hint) gets no fix try, as on the host.
        if (!opts.oneFix || first.agent?.hint) throw first;
        const fixed = await tryOneFix(errMessage(err), wrote);
        if (!fixed) throw first;
        ran = fixed.result;
        fixGuard = fixed.guard;
        agentResult = ran;
      }
      // The landing check (#1592): the change is on the selected element, or it is undone and the edit fails.
      for (const f of ran.changedFiles ?? []) {
        wrote.add(f); // a hand-written adapter may leave it out
        agentWrote.add(f);
      }
      const landing = fixGuard ?? guards[0]!;
      const verdict = await landing.verify(wrote, baseOf, ran.announced === true);
      if (verdict.refusal) {
        const put = await landing.restore();
        // What the agent changed without Inspa knowing what it held goes back to how it was before the edit.
        const rest = (await changedSoFar()).filter((f) => wrote.has(f) && !put.restored.includes(f) && !put.failed.includes(f));
        if (rest.length && before) await revertOutOfScope(root, rest, before, baseline);
        // Never "undone" when it was not (#1761): say which files still hold the agent's change, and where the save is kept.
        throw new EditFailure("agent-failed", refusedMessage(put));
      }
      if (verdict.split) splits.push(verdict.split);
      if (verdict.alsoChanged) alsoChanged.push(...verdict.alsoChanged);
      // The check pass (#444): look at the step before it lands. A blocking finding sends the agent back once, with
      // the findings (and screenshots) attached, in the same step: one commit, one Undo. Never a loop.
      // After a fix (RN-10) the agent has had its one extra call: the check looks, but sends nothing back.
      if (!fixGuard && checkPass && checkPass.retry !== false && baseline) {
        // Only what the step will hold: not files outside the designer scope (put back below), nor someone else's save.
        const changed = await changedSoFar();
        const notOurs = new Set([...splits.flatMap((x) => x.outside), ...outOfScope(scope, changed)]);
        const firstFiles = changed.filter((f) => !notOurs.has(f));
        // A page that uses a package that isn't installed yet can't be drawn, and that is no fault to send back.
        const added = (await stepChangeSet(root, firstFiles, baseline, [])).dependencies?.length;
        const looked = added ? undefined : await lookAt(1, firstFiles, baseline);
        throwIfCancelled(signal);
        if (looked && !looked.passed) {
          // The retry is shown its element as the first write left it: a fresh context, and a landing guard from it.
          let guard: LandingGuard | undefined;
          let retryContext: EditContext | undefined;
          try {
            const build = opts.buildContext ?? projectContext;
            // The first write may have moved the element (a line added above it): the retry is pointed at where it now is.
            const was = (await baseOf([target.file])).get(target.file);
            const now = await readFile(resolve(root, target.file), "utf8").catch(() => null);
            const moved = movedSelection(target, opts.selection, was, now);
            retryContext = await withAbort(
              Promise.resolve(build({ root, target: moved.target, selection: resolveSelection(root, moved.selection), prompt })),
              signal,
            );
            if (opts.marks?.length) retryContext.marks = opts.marks;
            guard = new LandingGuard(root, [retryContext]);
          } catch (err) {
            throwIfCancelled(signal);
            // The element moved or can't be read: the first result lands, marked.
            checkNotes.push(
              `The check could not send it back (${err instanceof LandingStartError ? "the element moved" : errMessage(err)}); the first result lands.`,
            );
          }
          if (guard && retryContext) {
            guards.push(guard);
            firstCheck = looked;
            sentBack = true;
            emit({ type: "agent-output", jobId, event: { type: "status", message: `Check: ${checkLine(looked)}. Sending it back once with the findings.` } });
            // The retry starts from the agent's first write: Inspa's own for this edit, so the landing check never takes
            // it for someone else's save (which would split the step in two).
            const firstTexts = new Map<string, string | null>();
            for (const f of firstFiles) {
              const text = await readFile(resolve(root, f), "utf8").catch(() => null);
              ownWrites.set(f, text);
              firstTexts.set(f, text);
            }
            const rewrote = new Set<string>();
            const retryTask: EditTask = withAnswers({
              ...task,
              prompt: `${agentPrompt}\n\n${retryNote(looked)}`,
              context: retryContext,
              ...(task.openRun?.emptyRouter ? { openRun: withFirstPages(task.openRun) } : {}),
              check: { attempt: 2, findings: looked.findings.filter((f) => f.blocking), ...(looked.shots ? { shots: looked.shots } : {}) },
            });
            const retryRun = opts.agent.run(retryTask, runOptions(guard, rewrote));
            try {
              const again = await withAbort(retryRun, signal);
              for (const f of again.changedFiles ?? []) rewrote.add(f);
              const v = await guard.verify(rewrote, baseOf, again.announced === true);
              if (v.refusal) {
                checkNotes.push(`The retry after the check was put back: ${refusedMessage(await guard.restore())}`);
              } else if (looksOnly(looked) && firstFiles.length && !(await changedSoFar()).some((f) => !notOurs.has(f))) {
                // The retry "fixed" the value by taking the whole change out, so the designer would be told it worked and
                // see nothing: the first result lands instead, marked.
                const back = await putBackRetry(guard, rewrote, firstTexts);
                const undid = "The retry after the check took the change out again";
                checkNotes.push(back.clean ? `${undid}; the first result lands.` : `${undid}, and not all of it could be put back: ${back.message}`);
              } else {
                if (v.split) splits.push(v.split);
                if (v.alsoChanged) alsoChanged.push(...v.alsoChanged);
                for (const f of rewrote) wrote.add(f);
                const usage = sumUsage([ran.usage, again.usage]);
                agentResult = {
                  summary: [ran.summary, again.summary].filter((t) => t.trim()).join("\n\nAfter the check: "),
                  ...(again.headline || ran.headline ? { headline: again.headline ?? ran.headline } : {}),
                  ...(usage ? { usage } : {}),
                  ...(ran.mode ? { mode: ran.mode } : {}),
                  ...(ran.widened || again.widened ? { widened: true } : {}),
                  ...(ran.warm || again.warm ? { warm: true } : {}),
                };
              }
            } catch (err) {
              const c = getCancelReason();
              if (c || err instanceof EditFailure) {
                guard.stop();
                await Promise.race([retryRun.catch(() => {}), sleep(grace)]);
                throw err instanceof EditFailure ? err : new EditFailure(c!.reason, c!.message);
              }
              // The second result lands either way: here that is the first one, marked. What the retry wrote before
              // it failed is put back first, so the step never holds half a retry while it says the first result landed.
              const why = errMessage(err);
              const back = await putBackRetry(guard, rewrote, firstTexts);
              checkNotes.push(
                back.clean
                  ? `The retry after the check failed (${why}); ${back.wrote ? "what it wrote was put back and " : ""}the first result lands.`
                  : `The retry after the check failed (${why}), and not all of what it wrote could be put back: ${back.message}`,
              );
            }
          }
        }
      }
    }
    const model = agentResult.usage?.model ?? opts.agent.model;
    const timing: EditTiming = {
      queuedAt: new Date(queuedAt).toISOString(),
      mode: agentResult.mode ?? "open",
      ...(model ? { model } : {}),
      ...stamps,
      agentFinishedMs: since(),
      ...(agentResult.widened ? { widened: true } : {}),
      ...(agentResult.warm ? { warm: true } : {}),
      ...(Object.keys(startDetail).length ? { start: startDetail } : {}),
    };

    await figma?.dropUnused(await changedSoFar()).catch(() => undefined);
    let files = await changedSoFar();
    // Parallel multi-select (#1367): hold each call to its own files, put a failed call's files back,
    // and keep what the others landed. No call landed anything: the edit failed.
    if (outcomes) {
      const back = confineParts(outcomes).revert.filter((f) => files.includes(f) && !undone.has(f));
      let stuck: string[] = [];
      if (back.length && before) {
        stuck = (await revertOutOfScope(root, back, before, baseline)).kept;
        files = await changedSoFar();
      }
      const failed = outcomes.filter((o) => !o.ok);
      if (failed.length === outcomes.length) {
        const why = failed.map((o) => `${o.group.file}: ${o.message ?? "the agent failed"}`).join(" ");
        throw agentFailure(`The ${opts.agent.name} agent could not change any of the ${outcomes.length} files. ${why}`, failed[0]!.error);
      }
      const said = groupsSummary(outcomes);
      agentResult.summary = stuck.length
        ? `${said.summary}\nCould not put back ${stuck.join(", ")}; undo this step to restore ${stuck.length === 1 ? "it" : "them"}.`
        : said.summary;
      if (said.headline) agentResult.headline = said.headline;
      timing.groups = timingGroups(outcomes);
    }
    let scopeRevert: ScopeRevert | undefined;
    const outside = outOfScope(scope, files);
    if (outside.length && before) {
      scopeRevert = await revertOutOfScope(root, outside, before, baseline);
      files = await changedSoFar();
    }
    // #1595: someone else saved a file while the agent ran. What only they changed is not this edit's, and the
    // edit's diff, check and step start from what each file held without the agent's change.
    if (splits.length) {
      const outsideOnly = new Set(splits.flatMap((x) => x.outside));
      files = files.filter((f) => !outsideOnly.has(f));
      const split: EditSplit = { before: new Map(splits.flatMap((x) => [...x.before])), after: new Map(splits.flatMap((x) => [...x.after])) };
      for (const [f, was] of await beforeEdit(files.filter((f) => !split.before.has(f)))) if (was !== undefined) split.before.set(f, was);
      if (baseline) {
        baseline = new Map(baseline);
        for (const [f, was] of split.before) baseline.set(f, was === null ? null : Buffer.from(was, "utf8"));
      }
      opts.onSplit?.(split);
    }
    emit({ type: "files-changed", jobId, files });
    let diffs: FileDiff[] | undefined;
    if (baseline && files.length) {
      try {
        diffs = await fileDiffs(root, files, baseline);
      } catch {
        diffs = undefined;
      }
    }
    let findings: Finding[] | undefined;
    let check: StepCheck | undefined;
    if (baseline) {
      const found = await designFindings(root, files, baseline, context.tokens, houseRules);
      findings = found?.findings; // undefined: the guardrail is advice; never fail the edit over it
      // The check pass (#444): what the step lands with, from the same findings the step shows.
      if (checkPass && found) {
        const last = await look({ ...lookInput(firstCheck ? 2 : 1, files, found), options: checkPass });
        check = stepCheck(firstCheck ?? last, firstCheck ? last : undefined);
        if (check.retried || check.marked) checkNotes.unshift(`Check: ${checkLine(check.result)}${check.marked ? ". Landed marked: needs a look." : "."}`);
      }
      // Next App Router: a Server Component given a hook/handler/browser global (#1174).
      if (findings) findings.push(...(await checkNextClientBoundary({ root, files }).catch(() => [])));
    }
    // Visual only (#239): a change to logic is flagged on the step and in the hand-off, whether or not the rule is on.
    // Advice like the check above: never fails the edit.
    let behaviourChange: BehaviourChange | undefined;
    if (baseline && files.length) {
      try {
        behaviourChange = await behaviourOf(root, files, baseline);
      } catch {
        behaviourChange = undefined;
      }
    }
    // #1592: said only of files that are in the edit. A prototype's screen is the agent's to write whole.
    const also = [...new Set(alsoChanged)].filter((f) => files.includes(f) && !f.startsWith(`${MADE_REAL_DIR}/`)).sort();
    // What each call landed, once nothing more is put back (the designer scope above included).
    const groupsDone: EditGroupResult[] | undefined = outcomes ? groupResults(outcomes, files) : undefined;
    const said = [agentResult.summary, ...checkNotes, ...(scopeRevert ? [scopeRevertNote(scopeRevert)] : []), ...(also.length ? [alsoChangedNote(also)] : [])];
    // Ask first (#142): a step over the designer's limits is held off the session until it is approved. With Visual
    // only on (#239), so is a step that changes behaviour.
    let needsApproval: NeedsApproval | undefined;
    // Read while the files still hold the change: a held one goes back.
    const reached = opts.askFirst && diffs ? changedParts(root, diffs) : [];
    if (opts.askFirst && files.length && before) {
      // A design's pictures are not files the agent chose to change.
      const counted = files.filter((f) => !figma?.files.includes(f));
      const gathered = await stepChangeSet(root, counted, baseline, controls.locks).catch(
        // Unreadable: the files rule still holds, and a lock in a changed file counts as changed.
        (): StepChangeSet => ({ files: counted, locked: controls.locks.filter((l) => files.includes(l.replace(/:\d+$/, ""))) }),
      );
      const at = opts.askFirst.reach;
      const shared = at && at.said !== "all" ? partsToAsk(reached, at) : [];
      const onlyHere = shared.length > 0 && at?.said === "here";
      const change: StepChangeSet = {
        ...gathered,
        ...(behaviourChange ? { behaviour: behaviourChange.reasons } : {}),
        ...(shared.length ? { shared } : {}),
      };
      const verdict = askFirst(controls.approval, change, { visualOnly: controls.visualOnly });
      if (verdict.needsApproval) {
        const note = askFirstNote(verdict, change, controls.approval);
        const summary = [...said, note].join("\n\n");
        const extra = {
          ...(change.locked?.length ? { locked: [...change.locked] } : {}),
          ...(change.dependencies?.length ? { dependencies: [...change.dependencies] } : {}),
          ...(shared.length ? { shared, ...(onlyHere ? { onlyHere } : {}) } : {}),
        };
        const info: HeldRunInfo = {
          id: jobId,
          at: new Date().toISOString(),
          prompt: opts.prompt,
          reasons: verdict.reasons,
          files,
          ...extra,
          summary,
          step: {
            ...opts.askFirst.step,
            summary,
            // #198: a guest's run names the guest in its step's author; keep that person, the adapter is the one that ran.
            author: { ...heldPerson(opts.askFirst.step), agent: opts.agent.name, ...(model ? { model } : {}) },
            ...(agentResult.usage ? { usage: agentResult.usage } : {}),
            // Visual only (#239): a held step keeps its Behaviour change flag when it is approved.
            ...(behaviourChange ? { behaviourChange } : {}),
            // The check pass (#444): the approved step keeps what its look found and its on-system score.
            ...(check ? { check } : {}),
            timing,
          },
        };
        const snap = before;
        try {
          // A file Inspa could not keep as it was (too big) cannot be put back: such a step is not held.
          const unknown = files.filter((f) => snap.has(f) && (baseline?.get(f) === undefined || baseline.get(f) === "too-big"));
          if (unknown.length) throw new Error(`${unknown.join(", ")} could not be kept as ${unknown.length === 1 ? "it was" : "they were"}`);
          const ref = await holdRun(root, info, async () => (await revertOutOfScope(root, files, snap, baseline)).kept);
          needsApproval = { id: jobId, ref, reasons: verdict.reasons, maxFiles: controls.approval.maxFiles, ...extra };
          said.push(note);
        } catch (err) {
          said.push(
            `This change needed your approval (${verdict.reasons.join(", ")}) but Inspa could not hold it: ${errMessage(err)}. It has landed; review it in History.`,
          );
        }
      }
    }
    emit({
      type: "done",
      jobId,
      files,
      ...(diffs ? { diffs } : {}),
      ...(findings ? { findings } : {}),
      ...(behaviourChange ? { behaviourChange } : {}),
      ...(needsApproval ? { needsApproval } : {}),
      ...(reached.length ? { pages: [...new Set(reached.flatMap((p) => p.pages))] } : {}),
      ...(check ? { check } : {}),
      summary: said.join("\n\n"),
      ...(also.length ? { alsoChanged: also } : {}),
      ...(scopeRevert ? { outOfScope: scopeRevert } : {}),
      ...(agentResult.headline ? { headline: agentResult.headline } : {}),
      ...(agentResult.usage ? { usage: agentResult.usage } : {}),
      author: { agent: opts.agent.name, ...(model ? { model } : {}) },
      timing,
      ...(agentResult.widened ? { widened: true } : {}),
      ...(groupsDone ? { groups: groupsDone, ...(groupsDone.some((g) => !g.ok) ? { partial: true } : {}) } : {}),
      durationMs: Date.now() - started,
    });
  } catch (err) {
    const f = err instanceof EditFailure ? err : agentFailure(errMessage(err), err);
    await fail(f);
  } finally {
    for (const g of guards) g.stop();
    if (timer) clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onUserAbort);
  }
}

function drawnResult({ headline }: DrawingAnswer): EditResult {
  const what = headline?.trim().replace(/[.\s]+$/, "");
  return { changedFiles: [], summary: `Made a new drawing next to yours${what ? `: ${what}` : ""}.`, announced: true };
}

/** The off-system findings on a step and what they were read from (`designFindings`). */
interface StepFindings {
  findings: Finding[];
  before: Record<string, string>;
  after: Record<string, string>;
  components: RebuiltComponent[];
}

/**
 * The off-system findings on the step's files, as the step shows them and the check pass looks at them: the
 * off-system guardrail, a raw element where a component exists, then the house rules (#1380), inline `inspa-ignore-*`
 * exceptions (#1376) and the team rules (#1496). Undefined when the files could not be read.
 */
async function designFindings(
  root: string,
  files: string[],
  baseline: DiffBaseline,
  tokens: EditContext["tokens"],
  houseRules: ReturnType<typeof readHouseRules>,
): Promise<StepFindings | undefined> {
  try {
    const checked = files.filter((f) => CHECKED_EXTENSIONS.some((ext) => f.endsWith(ext)) || f.endsWith(".jsx"));
    const { before: was, after: now } = await fileContents(root, checked, baseline);
    let findings = checkDiff({ before: was, after: now, ...(tokens ? { tokens } : {}) });
    let components: RebuiltComponent[] = [];
    try {
      components = componentsWithSource(root, loadConfig(root));
      findings = sortFindings([...findings, ...checkRebuilt({ before: was, after: now, components })]);
    } catch {
      // no components / unreadable config: the off-system findings still stand
    }
    findings = applyRules(applyHouseRules(findings, houseRules), { contents: now, rules: checkRulesFor(root) }).findings;
    return { findings, before: was, after: now, components };
  } catch {
    return undefined;
  }
}

/**
 * Visual only (#239): the edit's files as they were before it and are now, classified. Undefined when the change
 * is visual. A file that is gone was deleted; one that is there but was not read is too large to read.
 */
async function behaviourOf(root: string, files: string[], baseline: DiffBaseline): Promise<BehaviourChange | undefined> {
  return behaviourChangeOf(root, files, await fileContents(root, files, baseline));
}

/**
 * Ask first (#142): what a finished step changed, for the rules: its files, the packages it added to a
 * `package.json`, and the locked elements it changed. Reads the files before (`baseline`, else HEAD) and now.
 */
export async function stepChangeSet(root: string, files: string[], baseline: DiffBaseline | undefined, locks: readonly string[]): Promise<StepChangeSet> {
  const pkgs = files.filter((f) => f === "package.json" || f.endsWith("/package.json"));
  const lockFiles = [...new Set(locks.map((l) => l.replace(/:\d+$/, "")))].filter((f) => files.includes(f));
  const want = [...new Set([...pkgs, ...lockFiles])];
  if (!want.length) return { files };
  const head = await headBaseline(
    root,
    want.filter((f) => !baseline?.has(f)),
  );
  const wasOf = (f: string) => (baseline?.has(f) ? baseline.get(f) : head.get(f)) ?? null;
  const nowOf = (f: string) => readFile(resolve(root, f)).catch(() => null);
  const dependencies: string[] = [];
  for (const f of pkgs) {
    const was = wasOf(f);
    const now = await nowOf(f);
    dependencies.push(...addedDependencies(was === null || was === "too-big" ? null : was.toString("utf8"), now?.toString("utf8") ?? null));
  }
  const changed = new Map<string, ChangedFile>();
  if (lockFiles.length) {
    const dir = await mkdtemp(join(tmpdir(), "inspa-ask-first-"));
    try {
      for (const f of lockFiles) {
        const was = wasOf(f);
        if (was === "too-big") {
          changed.set(f, { before: "", hunks: null });
          continue;
        }
        const d = await buildFileDiff(dir, f, was, await nowOf(f));
        changed.set(f, { before: was === null ? null : was.toString("utf8"), hunks: d.binary || d.truncated ? null : d.diff });
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  const locked = touchedLocks(locks, changed);
  return { files, ...(dependencies.length ? { dependencies: [...new Set(dependencies)].sort() } : {}), ...(locked.length ? { locked } : {}) };
}

/** The line added to the step's summary when out-of-scope changes were put back (#737). */
export function scopeRevertNote(r: ScopeRevert): string {
  const list = (fs: string[]) => fs.join(", ");
  const parts: string[] = [];
  if (r.reverted.length)
    parts.push(`Reverted ${r.reverted.length} change${r.reverted.length === 1 ? "" : "s"} outside the designer scope: ${list(r.reverted)}.`);
  if (r.kept.length) parts.push(`Could not revert ${list(r.kept)} (outside the designer scope); undo this step or ask an engineer.`);
  return parts.join(" ");
}

function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason as EditFailure;
}

/** Reject as soon as `signal` aborts, with its reason. */
function withAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((res, rej) => {
    const onAbort = () => rej(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        res(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        rej(e);
      },
    );
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function abortMessage(reason: unknown): string {
  if (typeof reason === "string" && reason) return `Cancelled: ${reason}`;
  if (reason instanceof Error && reason.name !== "AbortError" && reason.message) return `Cancelled: ${reason.message}`;
  return "Cancelled";
}

function formatMs(ms: number): string {
  return ms >= 1000 && ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`;
}
