/**
 * Commands: the design session. History (cli `session-state.ts`: undo, redo, goto, drop, revert, new, rename, fork,
 * switch, checkpoint, discard, star), the Sessions view (list, overview), the diff viewer, before/after shots, the
 * prompt thread (`edit-api.ts`, `thread.ts`) and designer notes. Every history action is a POST that answers
 * `{ ok: true, session, files }` or refuses with {@link ErrorReplySchema} (`reason`: `busy`, `conflict` with `files`,
 * `invalid-request`, `no-session`, `nothing-to-undo`, `nothing-to-redo`, `no-changes`, `same-session`,
 * `session-failed`); the notes refuse with `no-note` or `invalid-request`.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";
import { FileDiffSchema } from "./shapes.js";
import { BehaviourChangeSchema, StepAuthorSchema, StepVoteSchema } from "../history.js";
import { StepCheckSchema } from "../check.js";
import { SessionHistorySchema } from "../history-turns.js";

/** An image body (`image/png`, or a thread image's own type), not JSON. */
const ImageBytes = z.instanceof(Uint8Array);

/** A step number: 0 is the session's start, 1.. its steps. */
const StepNumber = z.number().int().min(0);

/** What kind of edit made a step (core `CheckpointKind`). */
export const SessionStepKindSchema = z.enum([
  "prompt",
  "inspector",
  "variant",
  "manual",
  "text",
  "move",
  "tokens",
  "insert",
  "swap",
  "duplicate",
  "delete",
  "component",
  "revert",
  "pick",
]);

/** Where an edit's time went (core `EditTiming`), every `…Ms` counted from `queuedAt`. */
export const SessionStepTimingSchema = z.looseObject({
  queuedAt: z.string(),
  mode: z.enum(["direct", "scoped", "open"]),
  model: z.string().optional(),
  agentStartedMs: z.number().optional(),
  firstToolMs: z.number().optional(),
  firstWriteMs: z.number().optional(),
  agentFinishedMs: z.number().optional(),
  doneMs: z.number().optional(),
  reloadMs: z.number().optional(),
  widened: z.boolean().optional(),
  warm: z.boolean().optional(),
});

/** One History step as cli `publicSession` sends it. Step 0 is the start (`kind` of the session's first checkpoint). */
export const SessionStepSchema = z.object({
  n: StepNumber,
  kind: SessionStepKindSchema,
  prompt: z.string().optional(),
  summary: z.string().optional(),
  /** The element the edit targeted, `file:line`. */
  src: z.string().optional(),
  component: z.string().optional(),
  /** Multi-select: the other elements the same edit ran on. */
  also: z.array(z.object({ src: z.string(), component: z.string().optional() })).optional(),
  /** Select matching: how many elements the edit covered. */
  count: z.number().optional(),
  /** The app route the step was made on. */
  route: z.string().optional(),
  /** Starred: the designer's one-line reason. */
  star: z.string().optional(),
  model: z.string().optional(),
  /** Who asked and which agent made it (#141); `author.model` falls back to `model` for steps saved before it. */
  author: StepAuthorSchema.optional(),
  /** The vote behind a picked option, when the Cloud vote attached one. */
  vote: StepVoteSchema.optional(),
  elapsedMs: z.number().optional(),
  direct: z.literal(true).optional(),
  /** Visual only (#239): the step changed logic; the hand-off flags it "Behaviour change". */
  behaviourChange: BehaviourChangeSchema.optional(),
  timing: SessionStepTimingSchema.optional(),
  /** The check pass (#444, RN-11/RN-12): what the step landed with (findings, on-system score, retried, marked). */
  check: StepCheckSchema.optional(),
  /** What the step changed on disk, when it could be read. */
  files: z.array(z.string()).optional(),
  /** #879: the run (edit job) that made the step; a run's steps are one turn in History. */
  runId: z.string().optional(),
  /** #879: a `revert` step: the steps it took back. */
  reverts: z.array(z.number().int().min(1)).optional(),
  /** Set on the step Inspa adds by itself when a change follows an undo: the files are as after this earlier step. */
  back: z.number().int().min(0).optional(),
  /** ISO time. */
  at: z.string(),
});

/** The design session (cli `publicSession`): its steps, oldest first, and `cur`, the step the files are at. */
export const SessionSnapshotSchema = z.object({
  id: z.string(),
  name: z.string(),
  cur: StepNumber,
  steps: z.array(SessionStepSchema),
  /** The steps still in the app, which is what a pull request holds (core `designContents`). */
  changes: z.array(StepNumber).optional(),
});

/**
 * The step a write outside History just added (a kept component preview, a picked option), as cli `api.ts` answers
 * it beside the whole session: its number, kind and what History shows for it.
 */
export const AddedStepSchema = SessionStepSchema.pick({ n: true, kind: true, prompt: true, summary: true });

/** What every history action answers. `restored` / `removed` are there when the files moved. */
const historyReply = z.object({
  ok: z.literal(true),
  /** Every file that changed on disk. */
  files: z.array(z.string()),
  restored: z.array(z.string()).optional(),
  removed: z.array(z.string()).optional(),
  /** Reset to the start (`goto` with `discard`): where a copy of what was discarded is kept, under `.inspa/recovered/`. */
  recovered: z.string().optional(),
  session: SessionSnapshotSchema,
});

const sessionPost = (verb: string, summary: string, request: z.ZodType, response: z.ZodType = historyReply) =>
  defineCommand({ name: `session.${verb}`, group: "session", method: "POST", path: `/api/session/${verb}`, summary, request, response });

export const getSessionCommand = defineCommand({
  name: "session.get",
  group: "session",
  method: "GET",
  path: "/api/session",
  summary: "The design session on the canvas, or null before the first edit of a fresh session.",
  request: NoRequestSchema,
  response: z.object({ session: SessionSnapshotSchema.nullable() }),
});

/** History as a conversation (#879, C11): turns, direct edits and picks with their changes, newest first, by day. */
export const getSessionHistoryCommand = defineCommand({
  name: "session.history",
  group: "session",
  method: "GET",
  path: "/api/session/history",
  summary: "History as a conversation: each prompt turn, direct edit and pick with its changes, newest first, grouped by day.",
  request: NoRequestSchema,
  response: SessionHistorySchema,
});

export const undoSessionCommand = sessionPost("undo", "Back one step (409 nothing-to-undo at the start).", NoRequestSchema);
export const redoSessionCommand = sessionPost("redo", "Forward one step (409 nothing-to-redo).", NoRequestSchema);
export const gotoSessionCommand = sessionPost(
  "goto",
  "Jump to step n (0 is the start). With `discard` (n 0 only): reset every file to the start, including edits that never became a step, after a copy of what is discarded (the reply's `recovered`).",
  z.object({ n: StepNumber, discard: z.boolean().optional() }),
);
export const dropSessionCommand = sessionPost(
  "drop",
  "Remove step n; later steps are rebuilt without it (409 conflict when one builds on it).",
  z.object({ n: StepNumber.min(1) }),
);
export const revertSessionCommand = sessionPost(
  "revert",
  "Undo steps without losing the later ones, as one new `revert` step (409 conflict, nothing-to-undo).",
  z.union([z.object({ n: StepNumber.min(1) }), z.object({ steps: z.array(StepNumber.min(1)).min(1) })]),
  historyReply.extend({ reverted: z.array(z.number()), step: StepNumber }),
);
export const newSessionCommand = sessionPost("new", "Start a new session from the files as they are now.", z.object({ name: z.string().optional() }));
export const renameSessionCommand = sessionPost(
  "rename",
  "Rename the session on the canvas, or the one with `id` (then `session` is the canvas's, maybe null).",
  z.object({ name: z.string().trim().min(1), id: z.string().optional() }),
  historyReply.extend({ session: SessionSnapshotSchema.nullable() }),
);
export const forkSessionCommand = sessionPost(
  "fork",
  "Fork the current session (or `id`) at step n (default: its current step) and switch the canvas to the fork.",
  z.object({ n: StepNumber.optional(), name: z.string().optional(), id: z.string().optional() }),
);
export const switchSessionCommand = sessionPost(
  "switch",
  "Put another session of this repo on the canvas: the files move to its current step.",
  z.object({ id: z.string().min(1) }),
);
export const checkpointSessionCommand = sessionPost(
  "checkpoint",
  "Record the files as they are now (an outside agent's edits) as one `manual` step (409 no-changes).",
  z.object({
    summary: z.string().trim().min(1),
    prompt: z.string().nullish(),
    src: z.string().nullish(),
    route: z.string().nullish(),
    /** The outside agent that made the edits (its MCP client), and its model when it said (#141). */
    agent: z.string().nullish(),
    model: z.string().nullish(),
  }),
);
export const discardSessionCommand = sessionPost(
  "discard",
  "Remove a session's local data; discarding the canvas's session first moves the files off it.",
  z.object({ id: z.string().min(1) }),
  historyReply.extend({ discarded: z.string(), session: SessionSnapshotSchema.nullable() }),
);
export const starSessionCommand = sessionPost(
  "star",
  "Star step n of the current session with a one-line reason; `reason: null` removes the star.",
  z.object({ n: StepNumber.min(1), reason: z.string().trim().min(1).nullable() }),
);

/** A session the canvas can switch to (cli `sessionSummary`). `steps` counts the steps after the start. */
export const SessionSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  steps: z.number(),
  cur: StepNumber,
  updatedAt: z.string(),
  current: z.boolean(),
  forkedFrom: z.object({ id: z.string(), step: StepNumber }).optional(),
});

export const listSessionsCommand = defineCommand({
  name: "session.list",
  group: "session",
  method: "GET",
  path: "/api/session/list",
  summary: "The repo's sessions that start from HEAD, plus the current one, oldest first.",
  request: NoRequestSchema,
  response: z.object({ sessions: z.array(SessionSummarySchema) }),
});

/** A card of the Sessions view (cli `sessionCard`): the status is read from the handoff and the PR, never typed. */
export const SessionCardSchema = SessionSummarySchema.extend({
  openable: z.boolean(),
  changes: z.number(),
  /** The app routes the session's steps were made on. */
  screens: z.array(z.string()),
  starred: z.array(z.object({ n: StepNumber, title: z.string(), reason: z.string() })),
  status: z.enum(["draft", "in-review", "approved", "shipped", "closed", "handed-off"]),
  label: z.string(),
  branch: z.string().optional(),
  pr: z
    .object({
      number: z.number(),
      url: z.string().optional(),
      title: z.string().optional(),
      draft: z.boolean().optional(),
      checks: z.looseObject({ state: z.enum(["passing", "failing", "running"]), total: z.number(), failed: z.number() }).optional(),
    })
    .optional(),
  changedSinceHandoff: z.boolean(),
  changesSinceHandoff: z.number(),
  check: z.union([z.object({ findings: z.number(), contrast: z.number() }), z.object({ error: z.string() })]).optional(),
});

export const sessionOverviewCommand = defineCommand({
  name: "session.overview",
  group: "session",
  method: "GET",
  path: "/api/session/overview",
  summary: "A card per session of the repo: the canvas's first, then the most recently changed.",
  request: NoRequestSchema,
  response: z.object({ sessions: z.array(SessionCardSchema) }),
});

/** A comma-separated list of step numbers in a query string (`1,3`). */
const StepList = z.string().regex(/^[\d\s,]*$/);

export const sessionDiffCommand = defineCommand({
  name: "session.diff",
  group: "session",
  method: "GET",
  path: "/api/session/diff",
  summary: "What step N changed, or the session start to now without the `exclude`d steps (409 conflict).",
  request: z.object({ step: z.string().regex(/^\d+$/).optional(), exclude: StepList.optional() }),
  response: z.object({ diffs: z.array(FileDiffSchema) }),
});

/** One side of a step's shots: urls under `/api/session/shots/`, or why it was skipped. */
const ShotSide = z.object({ page: z.string().optional(), element: z.string().optional(), skipped: z.string().optional() });

export const sessionShotsCommand = defineCommand({
  name: "session.shots",
  group: "session",
  method: "GET",
  path: "/api/session/shots",
  summary: "Before/after screenshots per step up to the current one; waits for shots being taken unless `wait=0`.",
  request: z.object({ wait: z.string().optional() }),
  response: z.object({
    session: z.string().nullable(),
    cur: StepNumber,
    steps: z.array(
      z.object({
        n: StepNumber,
        before: ShotSide.optional(),
        after: ShotSide.optional(),
        conditions: z.looseObject({ width: z.number(), height: z.number(), theme: z.string().optional(), route: z.string().optional() }).optional(),
        pending: z.literal(true).optional(),
      }),
    ),
    compare: z.object({
      before: z.string().optional(),
      after: z.string().optional(),
      fromStep: z.number().optional(),
      toStep: z.number().optional(),
    }),
    /** How to get a screenshot browser. */
    fix: z.string(),
  }),
});

export const sessionShotCommand = defineCommand({
  name: "session.shot",
  group: "session",
  method: "GET",
  path: "/api/session/shots/:session/:file",
  summary: "One step screenshot, `<n>-<before|after>-<page|element>.png`, as `image/png` (404 when there is none).",
  request: NoRequestSchema,
  response: ImageBytes,
});

export const warmSessionShotsCommand = defineCommand({
  name: "session.warmShots",
  group: "session",
  method: "POST",
  path: "/api/session/shots/warm",
  summary: "Best effort: open the screen the designer is on in the step shooter, so the next edit's shots are quick.",
  request: z.object({
    route: z.string().optional(),
    view: z.object({ width: z.number(), height: z.number(), theme: z.string().optional() }).optional(),
  }),
  response: z.object({ ok: z.literal(true), warming: z.boolean() }),
});

/** One prompt edit of this server run (cli `PublicThreadEntry`), with its progress and result. */
export const SessionThreadEntrySchema = z.looseObject({
  id: z.string(),
  session: z.string().optional(),
  prompt: z.string(),
  /** The selection the edit ran on, as the edit API received it. */
  selection: z.looseObject({ src: z.string() }),
  status: z.enum(["running", "done", "error", "stopped"]),
  progress: z.array(z.string()),
  summary: z.string().optional(),
  headline: z.string().optional(),
  error: z.string().optional(),
  reason: z.string().optional(),
  /** What kind of failure, when the agent could tell (`agentErrorKind`). */
  errorKind: z.string().optional(),
  files: z.array(z.string()),
  durationMs: z.number().optional(),
  replaces: z.string().optional(),
  replacedBy: z.string().optional(),
  startedAt: z.string(),
  images: z.array(z.object({ mediaType: z.string(), name: z.string().optional(), ref: z.string(), url: z.string().optional() })).optional(),
  /** The session step the edit made, while it exists; `undone` when it is after the current step. */
  step: z.number().optional(),
  undone: z.boolean().optional(),
});

export const sessionThreadCommand = defineCommand({
  name: "session.thread",
  group: "session",
  method: "GET",
  path: "/api/session/thread",
  summary: "The prompt thread: the current session's prompt edits of this server run.",
  request: NoRequestSchema,
  response: z.object({ session: z.string().nullable(), entries: z.array(SessionThreadEntrySchema) }),
});

export const sessionThreadImageCommand = defineCommand({
  name: "session.threadImage",
  group: "session",
  method: "GET",
  path: "/api/session/thread/image",
  summary: "A reference image attached to a thread entry, from memory (404 once it was dropped).",
  request: z.object({ entry: z.string().min(1), i: z.string().regex(/^\d+$/) }),
  response: ImageBytes,
});

/** A designer note pinned to an element (core `DesignerNote`). */
export const SessionNoteSchema = z.object({
  id: z.string(),
  /** The marker number, stable for the note's life. */
  n: z.number(),
  src: z.string(),
  component: z.string().optional(),
  route: z.string().optional(),
  text: z.string(),
  /** The element is no longer on the page; `src` is where it was last. */
  detached: z.boolean().optional(),
  resolved: z.boolean().optional(),
  /** Handed to the chat. */
  sent: z.boolean().optional(),
  at: z.string(),
  updatedAt: z.string().optional(),
});

const notesReply = z.object({ ok: z.literal(true), notes: z.array(SessionNoteSchema) });
const noteReply = notesReply.extend({ note: SessionNoteSchema });

export const listSessionNotesCommand = defineCommand({
  name: "session.notes",
  group: "session",
  method: "GET",
  path: "/api/session/notes",
  summary: "The session's designer notes.",
  request: NoRequestSchema,
  response: z.object({ notes: z.array(SessionNoteSchema) }),
});

export const addSessionNoteCommand = defineCommand({
  name: "session.addNote",
  group: "session",
  method: "POST",
  path: "/api/session/notes",
  summary: "Pin a note to an element; starts the session if needed.",
  request: z.object({ src: z.string().min(1), text: z.string().min(1), component: z.string().optional(), route: z.string().optional() }),
  response: noteReply,
});

export const updateSessionNoteCommand = defineCommand({
  name: "session.updateNote",
  group: "session",
  method: "POST",
  path: "/api/session/notes/update",
  summary: "Change a note's text or element, or resolve it (404 no-note).",
  request: z.object({
    id: z.string().min(1),
    text: z.string().optional(),
    src: z.string().optional(),
    resolved: z.boolean().optional(),
    sent: z.boolean().optional(),
  }),
  response: noteReply,
});

export const deleteSessionNoteCommand = defineCommand({
  name: "session.deleteNote",
  group: "session",
  method: "POST",
  path: "/api/session/notes/delete",
  summary: "Delete a note (404 no-note).",
  request: z.object({ id: z.string().min(1) }),
  response: notesReply,
});

export const syncSessionNotesCommand = defineCommand({
  name: "session.syncNotes",
  group: "session",
  method: "POST",
  path: "/api/session/notes/sync",
  summary: "Mark the notes whose element is not on the page (`present`: its data-inspa-src values) as detached.",
  request: z.object({ present: z.array(z.string()), route: z.string().optional() }),
  response: notesReply,
});

export const sessionCommands = [
  getSessionCommand,
  getSessionHistoryCommand,
  undoSessionCommand,
  redoSessionCommand,
  gotoSessionCommand,
  dropSessionCommand,
  revertSessionCommand,
  newSessionCommand,
  renameSessionCommand,
  forkSessionCommand,
  switchSessionCommand,
  checkpointSessionCommand,
  discardSessionCommand,
  starSessionCommand,
  listSessionsCommand,
  sessionOverviewCommand,
  sessionDiffCommand,
  sessionShotsCommand,
  sessionShotCommand,
  warmSessionShotsCommand,
  sessionThreadCommand,
  sessionThreadImageCommand,
  listSessionNotesCommand,
  addSessionNoteCommand,
  updateSessionNoteCommand,
  deleteSessionNoteCommand,
  syncSessionNotesCommand,
] as const;
