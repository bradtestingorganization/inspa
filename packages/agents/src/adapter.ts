/**
 * The agent adapter interface. Every agent Inspa can drive (Claude Agent SDK,
 * the deterministic FakeAgent, later Codex/Cursor) implements `AgentAdapter`.
 */
import type { ExtraServer } from "./extra-servers.js";
import type { LookServer } from "./look-tools.js";
import type { CheckFinding, CheckShot } from "@inspa/protocol";
import type { SourceLocation } from "@inspa/protocol";
import type { VariantDirection } from "@inspa/protocol";
import type { PlanRequest } from "./plan-requests.js";
import type { ApprovedPlan, EditPlanRequest } from "./plan-requests.js";
import type { AgentUsage, WriteExpectation } from "./types.js";
import type { RunSandbox } from "./guest-sandbox.js";
import type { OpenRunContext } from "./open-run.js";
import type { ScreenScope } from "./screen.js";
import type { SkillText } from "./skills.js";

// moved to @inspa/agents
export type { AgentUsage, WriteExpectation } from "./types.js";

/** A design token from the project (e.g. a CSS custom property). */
/** What `@name` mentions in a prompt resolved to (#424). */
export interface MentionRefs {
  tokens: Array<{ name: string; value: string; file?: string }>;
  components: Array<{ name: string; file: string; line?: number }>;
}

export interface DesignToken {
  /** Token name, e.g. `--color-accent` or `color.accent`. */
  name: string;
  /** Resolved value, e.g. `#4f46e5`. */
  value: string;
  /** Where the token is defined, relative to the project root. */
  file?: string;
  /**
   * The token's value per theme (#747), e.g. `{ dark: "#17191e" }`, from
   * `[data-theme="dark"]` / `.dark` / `@media (prefers-color-scheme: dark)`
   * blocks. Absent when no theme overrides it; `value` is the base value.
   */
  themes?: Record<string, string>;
}

/**
 * Everything the agent needs to know about the selected element. Produced by
 * the context builder (#7); adapters only read it.
 */
export interface EditContext {
  /** The selected element's source location (file is relative to `cwd`). */
  target: SourceLocation;
  /** Props passed to the element/component, as shown in the overlay. */
  props?: Record<string, unknown>;
  /** Source lines around `target.line`, verbatim. */
  surroundingSource?: string;
  /** 1-based line number of the first line of `surroundingSource`. */
  surroundingStartLine?: number;
  /** The project's design tokens. */
  tokens?: DesignToken[];
  /**
   * Prompt @ mentions (#424): the tokens and shared components the designer named with
   * `@name` in the prompt, resolved against the project. Use exactly these.
   */
  mentions?: MentionRefs;
  /** Set when the selection is a shared component: which one the designer chose to edit. */
  scope?: EditScopeContext;
  /**
   * The element's computed styles as the overlay read them (#188), e.g.
   * `{ "padding": "12px 16px", "font-size": "14px" }`. Helps the planner be specific.
   */
  styles?: Record<string, string>;
  /**
   * Multi-select (#257): more elements the request applies to, besides `target`.
   * The agent makes the same change to every one of them in this one edit.
   */
  also?: AlsoTarget[];
  /**
   * Draw on the page (#734): the marks the designer drew over the screen, numbered as on the
   * annotated screenshot (attached as a reference image), each with the element it is on.
   */
  marks?: DrawnMark[];
  /**
   * Screen run (#1138, SR-2): the prompt is aimed at this screen. The server resolved its page, own files and shared
   * files (screen.ts); a run on the page is scoped to the own files, and the shared ones are named read-only.
   */
  screen?: ScreenScope;
}

/** One drawn mark (#734): a freehand stroke, box, arrow or text note, and the element under it. */
export interface DrawnMark {
  n: number;
  kind: "pen" | "box" | "arrow" | "note";
  /** A note's text. */
  text?: string;
  /** The element under the mark (`file:line:col`, a component instance's call site). */
  src?: string;
  component?: string;
  tag?: string;
  /** The mark's bounding box on the screenshot, CSS px. */
  rect?: { x: number; y: number; width: number; height: number };
}

/** One more selected element (#257): where it is and the lines around it. */
export interface AlsoTarget {
  target: SourceLocation;
  props?: Record<string, unknown>;
  /**
   * Their components (#1368): set when this element is a shared component the designer chose to
   * edit at its definition (`target` is then the definition), or one instance to edit at its call site.
   */
  scope?: EditScopeContext;
  /** Source lines around `target.line`, verbatim. */
  surroundingSource?: string;
  surroundingStartLine?: number;
}

/** "This instance" vs "the component" (#118). */
export interface EditScopeContext {
  kind: "instance" | "component";
  /** The shared component's name, e.g. `Button`. */
  component?: string;
  /** Call site of this instance (`file:line:col`), if known. */
  instance?: string;
  /** Where the component is defined (`file:line:col`), if known. */
  definition?: string;
  /** Number of JSX uses of the component in the app, if counted. */
  uses?: number;
  /**
   * #1611: the instance is a use of a component that is not in the project, or whose element has no
   * recorded source: only the use can be edited. `where` says where the component is, in plain words.
   */
  outside?: { from: "outside" | "package" | "unknown"; where?: string };
}

/** One edit request: the designer's prompt plus the element context. */
export interface EditTask {
  /** The designer's instruction, e.g. "make this header more prominent". */
  prompt: string;
  /** Context about the selected element. */
  context: EditContext;
  /**
   * 0-based variant index when generating several options ("give me 3"),
   * so each variant can be told to differ. Omitted for a single edit.
   */
  variant?: number;
  /** Total number of variants being generated, when `variant` is set. */
  variantCount?: number;
  /** The planned direction for this variant (#188): its name and the exact changes to make. */
  direction?: VariantDirection;
  /**
   * Retry (#444): which attempt at this option this is (2 = the first retry). The run gets
   * the same direction again and is asked for a fresh take on it. Omitted for a first run.
   */
  attempt?: number;
  /**
   * The check pass (#444, master doc › E15 › RN-11): this call is the one retry of a step inspa checked and found
   * wanting. `findings` are the blocking ones, also written into the prompt; `shots` are the frames it rendered. Not
   * `attempt`, which is a variant's regenerate.
   */
  check?: { attempt: 2; findings: CheckFinding[]; shots?: CheckShot[] };
  /**
   * RN-6 (#1201): what the designer already answered during this run (`ask_designer`), in the order asked. A run
   * that calls the agent again (the check pass's retry, RN-10's one fix) is a fresh call that would not know them;
   * the prompt lists them and tells the agent not to ask again. Omitted when nothing was asked.
   */
  answers?: DesignerAnswer[];
  /**
   * More like this (#444): the option this run starts from. Its changes are already in the
   * files; the run explores a close variation of it.
   */
  basedOn?: { letter: string; name?: string; summary?: string };
  /**
   * Chain editing (#207): the design session's earlier steps, newest first, so a
   * follow-up like "bigger" or "now the footer too" makes sense. Already capped
   * (see `capHistory`, ~4 KB in total). Omitted for the first edit of a session.
   */
  history?: EditHistoryStep[];
  /**
   * Follow up on a run (#197): the run this one follows (its parent's id, the parent edit's `jobId`). `history` then
   * holds the parent as `followUpHistory` builds it. A warm Claude session that ran the parent itself already has it
   * in its conversation, so it leaves `history` out; every other adapter (and a fresh warm session) sends it.
   */
  followsRun?: string;
  /** The chat this request is in. A kept-alive conversation serves one chat, so another chat's messages never reach it. */
  chat?: string;
  /**
   * Reference images (#269): screenshots or mocks the designer attached to this prompt,
   * as visual context for this one edit. Never written to the project.
   */
  images?: EditImage[];
  /**
   * Asset drop (#296): an icon or image Inspa just added to the repo for this edit.
   * The agent uses it on the selection (writes the `import` / `<img>`).
   */
  asset?: EditAsset;
  /**
   * Plan first (#736): the plan the designer approved (edited steps plus answers to the
   * agent's questions). The run carries it out as one edit.
   */
  plan?: ApprovedPlan;
  /**
   * The project's shared components (#738), for a build from a reference image:
   * the agent maps the design onto these and the tokens in `context`.
   * Capped at `INVENTORY_CAP`; `componentsTotal` says how many there are in all.
   */
  components?: Array<{ name: string; file: string; line?: number }>;
  componentsTotal?: number;
  /**
   * House rules (#1380): the text of the project's `.inspa/rules.md` (see `rules.ts`), already
   * capped. Every edit prompt carries it. Omitted when the project has none.
   */
  rules?: string;
  /** The skill the designer picked in the composer (skills.ts): its instructions go in the prompt. Never set on a guest's run. */
  skill?: SkillText;
  /** Saved context (core context-files.ts): named in the prompt so the run reads what is relevant. */
  contextFiles?: ContextFile[];
  /**
   * Visual only (#239): false leaves inspa's built-in Visual only rule out of the prompt (the project turned it off
   * in `.inspa/controls.json`). Omitted or true: every edit prompt carries it (`describeHouseRules`).
   */
  visualOnly?: boolean;
  /**
   * Scoped mode (#1370): `open` forces the open task (the agent may search and write anywhere in
   * the project) for an edit Inspa knows is broad, e.g. a new screen. Omitted: the adapter
   * picks `scoped` when the task targets one element or one file's elements (see `mode.ts`).
   */
  mode?: AgentMode;
  /**
   * Parallel multi-select (#1367): this task is one part of a change that runs as several agent
   * calls at once, one per source file. The run is always scoped to the part's own files and is
   * never retried as the open task (the other calls are editing the rest): it fails instead.
   */
  part?: EditPart;
  /**
   * Guest runs (#240, guest-sandbox.ts): `guest` when a guest of a shared session asked for this run. It then runs
   * on the host's machine with edit tools only (no shell, network or env), never touching secret files. An adapter
   * that can't sandbox it refuses the run instead of running it unsandboxed. Omitted: the host's own run.
   */
  sandbox?: RunSandbox;
  /**
   * Open run (#1133): the prompt was sent with nothing selected (`target: { kind: "open" }`). The run is told the
   * project's screens (open-run.ts) and states a plan first; with `openRun.plan` set it runs scoped to the plan's
   * files and their stylesheets. Not `mode: "open"`, which lifts every limit.
   */
  openRun?: OpenRunContext;
}

/** A question the agent asked the designer during a run (RN-6) and the answer it got (#1201). */
export interface DesignerAnswer {
  question: string;
  answer: string;
}

/** One of the agent calls a multi-select change runs as at once (#1367). */
export interface EditPart {
  /** 0-based index of this call, and how many calls there are. */
  index: number;
  of: number;
  /** The files the other calls are editing right now; this call leaves them alone. */
  otherFiles: string[];
}

/** How an agent run is limited (#1370): to the named files and read/edit tools, or not at all. */
export type AgentMode = "scoped" | "open";

/** A file Inspa added to the project's assets folder for this edit (#296). */
export interface EditAsset {
  /** Root-relative POSIX path, e.g. `src/assets/logo.svg`. */
  path: string;
  /** How to reference it from the selected element's file (import vs public URL). */
  importHint: string;
}

/** Image types a reference image may have (#269). */
export const EDIT_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type EditImageType = (typeof EDIT_IMAGE_TYPES)[number];
/** At most this many reference images per prompt, each at most `MAX_EDIT_IMAGE_BYTES` (decoded). */
export const MAX_EDIT_IMAGES = 4;
export const MAX_EDIT_IMAGE_BYTES = 4 * 1024 * 1024;

/** One reference image (#269): base64 bytes plus their media type. */
export interface EditImage {
  mediaType: EditImageType;
  /** Base64 (no `data:` prefix). */
  data: string;
  /** The file name, when the designer picked or dropped a file. */
  name?: string;
}

export type ContextKind = "link" | "transcript" | "doc" | "chat" | "picture" | "video" | "audio" | "file";

/** A piece of saved context the run may read. */
export interface ContextFile {
  /** Root-relative, with forward slashes. */
  path: string;
  kind: ContextKind;
  title: string;
  /** How a text begins, so the agent can tell what it is about. */
  start?: string;
}

/** One earlier step of the design session, as the agent sees it (#207). */
export interface EditHistoryStep {
  /** The designer's prompt for that step. */
  prompt: string;
  /** The element it targeted, `file:line[:col]`. */
  src?: string;
  /** The element's component, e.g. `InvoiceTable`. */
  component?: string;
  /** Files that step changed. */
  files: string[];
  /** The agent's summary of what it did. */
  summary?: string;
  /** The step's unified diff, trimmed to fit the history budget. */
  diff?: string;
}

/** Progress events streamed to the UI while the agent works. */
export type AgentEvent =
  | { type: "status"; message: string }
  | { type: "text"; message: string }
  | { type: "tool"; message: string; tool: string }
  | { type: "file-changed"; message: string; file: string };

/**
 * Where the start of a run went (#1701): what an adapter can tell about the time before its agent's
 * first tool call. Inspa stamps its own clock when a mark arrives (`RunOptions.onMark`); the numbers
 * inside a mark are the provider's own, passed on as reported and left out when it reported none.
 *
 *  - `prompt`: the adapter built the prompt it hands the agent. `chars` is its length, `files` the
 *    files it names for a scoped run, `images` the reference images attached.
 *  - `ready`: the agent took the request: its process is up and signed in. `session` is the agent's
 *    own session id and `turn` the number of this request in that session (1 on a new session), so
 *    two edits with the same `session` and rising `turn` ran on one kept-alive agent. `warm` says
 *    the adapter used an agent it had kept alive.
 *  - `first-output`: the model's first output arrived. `contextTokens` is what the first model call
 *    was sent (prompt-cache reads and writes included) and `cacheReadTokens` how much of it the
 *    provider read from its prompt cache.
 *  - `report`: what the agent says about itself once the run is over: `requestMs` from taking the
 *    request to sending the first model request, `ttftMs` the time to the first token, `apiMs` the
 *    time spent in model calls, `turns` the number of model turns.
 */
export type AgentMark =
  | { type: "prompt"; chars: number; files?: number; images?: number }
  | { type: "ready"; session?: string; turn?: number; warm?: boolean }
  | { type: "first-output"; contextTokens?: number; cacheReadTokens?: number }
  | { type: "report"; requestMs?: number; ttftMs?: number; apiMs?: number; turns?: number };

export interface RunOptions {
  /** Absolute path of the working tree the agent may edit. Nothing outside it. */
  cwd: string;
  /** Aborts the run. Adapters reject with an `AbortError`. */
  signal?: AbortSignal;
  /** How far a question that only reads (`planOpen`) may go, in turns: following an app's code takes more than a plan. */
  turns?: number;
  /** Receives progress events. */
  onEvent?: (event: AgentEvent) => void;
  /** Receives the marks of the run's start (#1701). Optional for adapters; it never throws. */
  onMark?: (mark: AgentMark) => void;
  /**
   * The landing check (#1592, edit/landing.ts): an adapter that can tell calls this right before
   * its agent writes `file` (absolute, or relative to `cwd`), every time, so Inspa knows what the
   * file held when the agent wrote over it. It only reads the file; it never throws.
   * `expect` (#1780): what the write will leave in the file, when the adapter knows it exactly. Then
   * only that text is the agent's, and any other text is someone else's, whenever it lands.
   */
  beforeWrite?: (file: string, expect?: WriteExpectation) => void;
  /**
   * #1780: the tool call that wrote `file` has finished, its own hooks included (a project's
   * PostToolUse formatter). Called by an adapter that passed `expect` with `hooks`: until then, a
   * text after the expected one is that tool call's (its hooks rewriting the file), not someone else's.
   */
  afterWrite?: (file: string) => void;
  /**
   * Follow up on a run (#197): this run's id (the edit's `jobId`), so a warm Claude session can tell which runs it
   * served and a later follow-up to one of them (`EditTask.followsRun`) continues the same conversation.
   */
  runId?: string;
  /**
   * RN-6, the agent's `ask_designer` tool: ask the designer and wait for the answer. The run is `waiting` meanwhile and
   * never guesses past the question. Absent when nobody can answer (a run outside the editor): the agent decides itself.
   */
  ask?: (question: { text: string; quickAnswers?: string[]; target?: string }) => Promise<string>;
  /** Inspa's MCP server for the app open in `cwd`: the run gets its looking tools (look-tools.ts). Unset: none. */
  look?: LookServer;
  /** The MCP servers the person added to the chat (extra-servers.ts). Never for a guest's run. Unset: none. */
  servers?: readonly ExtraServer[];
}

/** Result of an agent run. */
export interface EditResult {
  /** Files the agent changed, relative to `cwd`, forward slashes, sorted. */
  changedFiles: string[];
  /** Human-readable summary from the agent. */
  summary: string;
  /**
   * One plain-language line (#334), at most ~90 characters, no file names or CSS,
   * e.g. "Larger, bolder header with more spacing". Shown before the summary.
   */
  headline?: string;
  /**
   * What the run cost (#995), as the provider reported it. Undefined when the provider
   * reported nothing; a field it did not report stays undefined (never a made-up 0).
   */
  usage?: AgentUsage;
  /** Scoped mode (#1370): how the run that produced this result was limited. Omitted = `open`. */
  mode?: AgentMode;
  /** Scoped mode (#1370): the scoped run could not finish, so the edit ran again as the open task. */
  widened?: boolean;
  /** Warm agent (#1371): the run used the agent kept warm for the design session. */
  warm?: boolean;
  /**
   * The landing check (#1592): this run called `RunOptions.beforeWrite` before every write it made, and
   * it has no other way to change a file. A change to a selected file it did not announce is then
   * someone else's for certain. Left out by an adapter that only learns of a write afterwards.
   */
  announced?: boolean;
}

/** What a warm agent is primed with once per design session (#1371), besides the tokens of its first edit. */
export interface SessionPrimer {
  /** The project's shared components (capped), so an edit's prompt need not list them. */
  components?: Array<{ name: string; file: string; line?: number }>;
  componentsTotal?: number;
}

/** The small interface every agent implements. */
export interface AgentAdapter {
  /** Stable adapter id, e.g. `fake` or `claude`. */
  readonly name: string;
  /** The model this adapter was asked to use (#524); undefined = the provider's default. */
  readonly model?: string;
  run(task: EditTask, opts: RunOptions): Promise<EditResult>;
  /**
   * Plan N directions for "give me N options" (#188) without editing anything.
   * Returns the agent's raw answer; `parsePlan` reads it. Optional: without it
   * (or when the answer is malformed) variants fall back to "a distinct take".
   */
  plan?(req: PlanRequest, opts: RunOptions): Promise<string>;
  /**
   * Plan first (#736): propose a numbered plan plus up to 3 questions for a (broad) request,
   * without editing anything. Returns the agent's raw answer; `parseEditPlan` reads it.
   */
  planEdit?(req: EditPlanRequest, opts: RunOptions): Promise<string>;
  /**
   * Open run (#1133): answer `prompt` (open-run.ts `buildOpenPlanPrompt`, for `task`) with the plan's `PLAN:` lines,
   * reading the project as needed and editing nothing. `planOpenRun` reads the answer. Optional: an adapter without it
   * cannot take an open run.
   */
  planOpen?(task: EditTask, prompt: string, opts: RunOptions): Promise<string>;
  /**
   * Warm agent (#1371): the designer selected something in `cwd`, so an edit is likely. An adapter
   * that can keep its agent warm starts it now (no model call) and reuses it for the next edits
   * there; it shuts it down itself when idle. Never throws; adapters without it leave it out.
   * `primer` is only called when a new warm agent starts.
   */
  prepare?(opts: { cwd: string; primer?: () => SessionPrimer; look?: LookServer; servers?: readonly ExtraServer[] }): void;
}

/** Hand a mark of the run's start to whoever asked for them (#1701). A mark is a measurement: it never fails the run. */
export function sendMark(opts: Pick<RunOptions, "onMark">, mark: AgentMark): void {
  try {
    opts.onMark?.(mark);
  } catch {
    /* the edit goes on */
  }
}

/** Throw a DOM-style AbortError if the signal is aborted. */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error("The agent run was aborted");
    err.name = "AbortError";
    throw err;
  }
}
