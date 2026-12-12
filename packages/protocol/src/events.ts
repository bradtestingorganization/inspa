/**
 * Daemon events (#12, docs/architecture.md › Processes and wires: "editor ⇄ daemon = commands (RPC) + events on one
 * WebSocket"; master doc › ARCH-Target). What the daemon tells the editor happened, on one socket
 * (`GET /api/events`, upgraded), so the editor's session store is fed by events and changed only by commands.
 *
 * ## Events ({@link DaemonEventSchema}), each a `type` and its fields
 * - `run.*`: an agent run (`runId`), #314's {@link RunEventSchema} (`./run-events.ts`): `run.created`, `run.state`,
 *   `run.progress`, `run.cost`, `run.question`, `run.check`. The daemon sends them from the edit stream today (core
 *   `editRunEvents`), so the editor's run cards fold them with `applyRunEvent`.
 * - `step.added` / `step.moved`: the design session's History. A step was added (the whole step, as `GET /api/session`
 *   sends it), or the files moved to another step (undo, redo, goto, switch) and `files` changed on disk.
 * - `file.changed`: files under the project root changed, by inspa (`inspa`) or by someone else (`outside`: an editor,
 *   an outside agent, git).
 * - `hmr.applied`: the app frames picked up a change: the dev server sent the page a hot update (or a full reload),
 *   read through the app's proxy, once per update however many frames hear it (the daemon's `hmr-events.ts`). Only
 *   sent when the app is proxied; with the Vite or Next build plugin the page talks to the dev server directly.
 * - `presence.join` / `presence.update` / `presence.leave`: who else is in the editor (the members of `GET
 *   /api/presence`, Inspa Cloud's room).
 * - `frames.snapshot.updated`: a frame has a newer snapshot tile (its first, or a re-shot after a hot reload; SH-3,
 *   `./frame-snapshots.ts`).
 * - `frames.status.changed` / `project.build.changed` (FR-8, ./frame-status.ts): a frame can't show its screen and why
 *   (crashed, sign-in, snapshot), or the project's build broke or was fixed (one event for the project).
 * - `frames.states.changed` (FR-3, FR-10, #440; ./frame-states.ts): a frame's states changed (a pin or an unpin), with
 *   its whole report.
 * - `runs.queue` (#556, ./commands/run-queue.ts): the run scheduler's queue changed: the queued ids, in the order
 *   they will start.
 * - `question.asked` / `question.answered` / `comment.created` (#556, ./commands/questions.ts): an MCP agent's
 *   `ask_designer` card opened or was answered, or its `post_comment` pinned a comment to an element.
 * - `history.entry` (#879, C11): an entry of the History and changes sheet landed or changed ({@link HistoryEntryEventSchema}).
 * - `options.measured` (#456, E15 › RN-13): a ×3 set was made, or an option in it retried, varied or combined, and each
 *   option's metrics from the check pass (on-system, contrast, accessibility, bundle size change) are what the options
 *   route now serves. x3 options are not runs, so they are their own event, keyed by option id.
 * - `agent.signin` (#1442, ON-4): the agent's own login, started by `setup.agentSignIn`: `started`, `waiting` (the
 *   agent opened a browser; `url` when it printed one), then `signed-in` or `failed` with one line for the designer.
 *   Never carries a key or a token.
 *
 * ## The socket ({@link EventSocketFrameSchema}): the daemon sends, the editor only listens
 * Every event gets a `seq` (1, 2, 3, … for one daemon process, `boot`) and the time it was sent. The daemon keeps the
 * last N events. A client that reconnects passes the `boot` and the last `seq` it saw (`?boot=…&after=…`) and gets
 * the events it missed, then the live ones, with none twice. The first frame is always `hello`:
 * - `replay: "none"`: no `after` was sent; live events follow.
 * - `replay: "complete"`: every event after `after` follows (`replayed` of them), then the live ones. Presence is
 *   state, so its replay is coalesced: of a member's `presence.update`s only the newest is kept (none once it left), and
 *   joins and leaves are all kept. Fold presence as upsert on join or update, delete on leave; an update can come for a
 *   member whose join was before `after`. Live frames are never coalesced. So the `seq`s of a replay can skip: a
 *   skipped `seq` is a superseded presence update, not a lost event; only `gap` means something was lost.
 * - `replay: "gap"`: some events after `after` are no longer kept; nothing is replayed. Read the state again with
 *   commands and go on from `latest`.
 * - `replay: "reset"`: `boot` is another daemon process (it restarted), so its `seq` started over; as for `gap`.
 * A client that reads events too slowly is closed with code {@link EVENT_SOCKET_TOO_SLOW}; it reconnects with `after`.
 */

import { z } from "zod";
import { PresenceMemberSchema } from "./commands/presence.js";
import { SessionStepSchema } from "./commands/session.js";
import { RunEventSchema } from "./run-events.js";
import { FrameSnapshotUpdatedEventSchema } from "./frame-snapshots.js";
import { FrameStatusChangedEventSchema, ProjectBuildChangedEventSchema } from "./frame-status.js";
import { FrameStatesChangedEventSchema } from "./frame-states.js";
import { OptionMetricsSchema } from "./explore.js";
import { HistoryEntrySchema } from "./history-turns.js";
import { RunQueueEventSchema } from "./commands/run-queue.js";
import { CommentCreatedEventSchema, QuestionAnsweredEventSchema, QuestionAskedEventSchema } from "./commands/questions.js";

/** The socket's path on the daemon (an HTTP `GET` that upgrades to a WebSocket). */
export const EVENT_SOCKET_PATH = "/api/events";
/** The frames' version; `hello.v`. Raised when a frame changes in a way an older editor can't read. */
export const EVENT_SOCKET_VERSION = 1;
/** How many events the daemon keeps for clients that reconnect, unless it is told otherwise. */
export const EVENT_REPLAY_CAPACITY = 500;
/** The close code for a client that fell too far behind (an application code, 4000–4999). */
export const EVENT_SOCKET_TOO_SLOW = 4008;

/** A root-relative file path. */
const FilePath = z.string().min(1).max(1000);
const FileList = z.array(FilePath).min(1).max(1000);

// ── step.* ──

export const StepAddedEventSchema = z.object({
  type: z.literal("step.added"),
  sessionId: z.string().min(1),
  step: SessionStepSchema,
});

export const StepMovedEventSchema = z.object({
  type: z.literal("step.moved"),
  sessionId: z.string().min(1),
  /** The step the files are at now (0 is the session's start). */
  cur: z.number().int().min(0),
  /** What changed on disk; empty when the move changed no file. */
  files: z.array(FilePath).max(1000),
});

// ── file.changed, hmr.applied ──

export const FileChangedEventSchema = z.object({
  type: z.literal("file.changed"),
  files: FileList,
  /** `inspa`: the daemon wrote them (an edit, a step). `outside`: anyone else. */
  by: z.enum(["inspa", "outside"]),
});

export const HmrAppliedEventSchema = z.object({
  type: z.literal("hmr.applied"),
  /** The files the update was for, when the dev server said. */
  files: FileList.optional(),
  /** The app route of the frame that applied it, `/invoices`. */
  route: z
    .string()
    .max(2000)
    .regex(/^\/(?!\/)/)
    .optional(),
  /** From the write to the update applied, when known. */
  ms: z.number().nonnegative().optional(),
});

// ── presence.* ──

export const PresenceJoinEventSchema = z.object({ type: z.literal("presence.join"), member: PresenceMemberSchema });
export const PresenceUpdateEventSchema = z.object({ type: z.literal("presence.update"), member: PresenceMemberSchema });
export const PresenceLeaveEventSchema = z.object({
  type: z.literal("presence.leave"),
  id: z.string().min(1),
  reason: z.enum(["closed", "timeout"]),
});

// ── options.measured ──

/** One option of the set and its metrics; `metrics` is absent when the check pass couldn't run on it. */
export const MeasuredOptionSchema = z.object({
  id: z.string().min(1).max(500),
  letter: z.string().min(1).max(8),
  metrics: OptionMetricsSchema.optional(),
});

export const OptionsMeasuredEventSchema = z.object({
  type: z.literal("options.measured"),
  /** What made the set change: a new set, a retried option, more like one, or a combination. */
  reason: z.enum(["made", "retried", "more", "combined"]),
  /** Every option of the set as the options route serves it now. */
  options: z.array(MeasuredOptionSchema).max(16),
});
export type OptionsMeasuredEvent = z.infer<typeof OptionsMeasuredEventSchema>;

/**
 * `history.entry` (#879, C11): an entry of the History and changes sheet was added or changed (a run's step landed, a
 * direct edit, a pick, a revert that took changes back, a behaviour change skipped). `entry` is the whole entry as
 * `GET /api/session/history` lists it; `counts` feed the History button's dot and count.
 */
export const HistoryEntryEventSchema = z.object({
  type: z.literal("history.entry"),
  sessionId: z.string().min(1),
  entry: HistoryEntrySchema,
  counts: z.object({ entries: z.number().int().min(0), changes: z.number().int().min(0) }),
});
export type HistoryEntryEvent = z.infer<typeof HistoryEntryEventSchema>;

/** Every event but `run.*`, by `type`. */
// ── agent.signin ──

/** The agent's own login (#1442): progress and result of `setup.agentSignIn`. */
export const AgentSignInEventSchema = z.object({
  type: z.literal("agent.signin"),
  agent: z.string().min(1),
  state: z.enum(["started", "waiting", "signed-in", "failed"]),
  /** One line for the designer (`failed`: why, as the agent said it). */
  message: z.string().max(2000).optional(),
  /** The sign-in page the agent printed, when it printed one (`waiting`). */
  url: z.string().url().max(2000).optional(),
});
export type AgentSignInEvent = z.infer<typeof AgentSignInEventSchema>;

export const KnownDaemonEventSchema = z.discriminatedUnion("type", [
  AgentSignInEventSchema,
  StepAddedEventSchema,
  StepMovedEventSchema,
  FileChangedEventSchema,
  HmrAppliedEventSchema,
  PresenceJoinEventSchema,
  PresenceUpdateEventSchema,
  PresenceLeaveEventSchema,
  FrameSnapshotUpdatedEventSchema,
  FrameStatusChangedEventSchema,
  FrameStatesChangedEventSchema,
  ProjectBuildChangedEventSchema,
  OptionsMeasuredEventSchema,
  HistoryEntryEventSchema,
  RunQueueEventSchema,
  QuestionAskedEventSchema,
  QuestionAnsweredEventSchema,
  CommentCreatedEventSchema,
]);

/** One event the daemon sends on the event socket. */
export const DaemonEventSchema = z.union([KnownDaemonEventSchema, RunEventSchema]);
export type DaemonEvent = z.infer<typeof DaemonEventSchema>;
export type DaemonEventType = DaemonEvent["type"];

// ── the socket ──

/** A daemon process: its `seq` numbers start over when it restarts. */
const Boot = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const Seq = z.number().int().positive();

export const EventReplaySchema = z.enum(["none", "complete", "gap", "reset"]);
export type EventReplay = z.infer<typeof EventReplaySchema>;

/** The first frame on every connection. */
export const EventHelloFrameSchema = z.object({
  kind: z.literal("hello"),
  v: z.literal(EVENT_SOCKET_VERSION),
  boot: Boot,
  /** The newest event's `seq`; 0 before the first. */
  latest: z.number().int().min(0),
  replay: EventReplaySchema,
  /** How many events are replayed right after this frame (`complete` only; 0 otherwise). */
  replayed: z.number().int().min(0),
});
export type EventHelloFrame = z.infer<typeof EventHelloFrameSchema>;

/** One event, numbered. */
export const EventFrameSchema = z.object({
  kind: z.literal("event"),
  seq: Seq,
  /** ISO time the daemon sent it. */
  at: z.string().min(1),
  event: DaemonEventSchema,
});
export type EventFrame = z.infer<typeof EventFrameSchema>;

/** Any frame the daemon sends on the event socket (JSON text frames). */
export const EventSocketFrameSchema = z.discriminatedUnion("kind", [EventHelloFrameSchema, EventFrameSchema]);
export type EventSocketFrame = z.infer<typeof EventSocketFrameSchema>;

/**
 * The socket's query string: `boot` and `after` from the last connection to resume it, both or neither. Every value
 * a string, as `URLSearchParams` gives it.
 */
export const EventSocketQuerySchema = z
  .object({
    boot: Boot.optional(),
    after: z
      .string()
      .regex(/^(0|[1-9]\d{0,15})$/)
      .optional(),
  })
  .refine((q) => (q.boot === undefined) === (q.after === undefined), "send boot and after together");
export type EventSocketQuery = z.infer<typeof EventSocketQuerySchema>;
