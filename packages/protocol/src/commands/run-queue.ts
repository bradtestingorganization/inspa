/**
 * The prompt queue and one prompt over many targets (#14, master doc › AG-Features › Many prompts; Staying in control
 * › Stop all, Budgets per run). Core's side is the run scheduler (`packages/core/src/agent/scheduler.ts`: `enqueue`,
 * `stop`, `stopAll`, `reorder`, `subscribeQueue`).
 *
 * - `runs.enqueue { prompt, targets[], budget?, marks?, mentions? }`: one run per target, asked in the order given;
 *   each starts at once when its files are free and a slot is open, else it is `queued`. Answers with the runs. A bad
 *   target asks none (400).
 * - `runs.cancel { id }`: a queued run never starts; a going one is stopped. Its steps stay on its ref. 404
 *   `not-found`; 409 `not-cancellable` for a run that has ended or is landing.
 * - `runs.stopAll`: stop every queued and going run (the runs landing finish landing). Answers with the ids stopped.
 * - `runs.reorder { ids }`: those queued runs go first, in that order; the other queued runs follow as they were;
 *   running and ended runs keep their place. 409 `not-queued` (and nothing moves) when an id is not a queued run.
 * - `runs.runInLane { id }` (#144, RN-3 Waiting card): a queued run waiting on another run's files starts now in its
 *   own worktree lane and lands after, when lanes are on in Settings (`lanes`, the most lanes at once) and one is free.
 *   404 `not-found`; 409 `no-lane` (not queued behind another run, lanes off, or every lane in use).
 * - `runs.edit { id, prompt?, budget? }` (AG-Features › Prompt queue: "edit before it starts"): a queued run's prompt
 *   and its ceiling (`budget: null` takes it off) change before it starts. 404 `not-found`; 409 `not-queued` (it has
 *   started or ended: nothing changes).
 * - `runs.pause` / `runs.resume` (AG-Features › Stop all, pause queue): no queued run inspa drives starts while the
 *   queue is paused; going runs go on and land, and an MCP client's `claim_scope` is still granted. Answers with
 *   `paused` and the queued ids; asking twice is not an error.
 * - Event `runs.queue { queued, paused }`: the queued ids, in the order they will start, and whether the queue is
 *   paused, after every change of either.
 *
 * A run stopped at its ceiling (`budget`: tokens are `inputTokens + outputTokens`, dollars `costUsd` when the
 * provider reports it) is `stopped` with `stopReason: "budget"` and does not land; its steps stay on its ref.
 *
 * The daemon owns one run scheduler (cli `scheduler-routes.ts`) and serves them all on it ({@link daemonRunQueueCommands},
 * in `COMMANDS`), and sends `runs.queue` (in `DaemonEventSchema`). `runs.enqueue` turns each target into its run's
 * write lease (the target's file) and the daemon's edit agent's work on it; a target that is not a location of a file
 * inside the project is 400 `bad-target`, one whose file holds an element locked from agents is 403 `locked` (none is
 * asked either way), and a daemon with no agent answers 503 `no-agent`.
 */

import { z } from "zod";
import { DrawnMarkSchema, MAX_DRAWN_MARKS } from "./agent-edit.js";
import { defineCommand, NoRequestSchema } from "./command.js";
import { RunIdSchema } from "./runs.js";
import { MentionRefsSchema, RunBudgetSchema, RunRecordSchema } from "../run.js";

/** The most targets one prompt asks over. */
export const MAX_ENQUEUE_TARGETS = 100;

/** One target: the element asked about, `file:line[:col]`. */
const TargetSchema = z.string().min(1).max(1000);

export const EnqueueRunsRequestSchema = z.object({
  prompt: z.string().refine((s) => s.trim() !== "", "a prompt"),
  targets: z.array(TargetSchema).min(1).max(MAX_ENQUEUE_TARGETS),
  /** The ceiling of each run, not of the batch. */
  budget: RunBudgetSchema.optional(),
  marks: z.array(DrawnMarkSchema).max(MAX_DRAWN_MARKS).optional(),
  mentions: MentionRefsSchema.optional(),
});

export const enqueueRunsCommand = defineCommand({
  name: "runs.enqueue",
  group: "runs",
  method: "POST",
  path: "/api/runs/enqueue",
  summary: "Ask one prompt over one or many targets: one run per target, each running or queued. 400 bad-target, 403 locked (none is asked), 503 no-agent.",
  request: EnqueueRunsRequestSchema,
  response: z.object({ ok: z.literal(true), runs: z.array(RunRecordSchema).min(1) }),
});

export const cancelRunCommand = defineCommand({
  name: "runs.cancel",
  group: "runs",
  method: "POST",
  path: "/api/runs/cancel",
  summary: "Cancel a run: a queued one never starts, a going one stops; its steps stay on its ref. 404 not-found, 409 not-cancellable.",
  request: z.object({ id: RunIdSchema }),
  response: z.object({ ok: z.literal(true), id: RunIdSchema }),
});

export const stopAllRunsCommand = defineCommand({
  name: "runs.stopAll",
  group: "runs",
  method: "POST",
  path: "/api/runs/stop-all",
  summary: "Stop all: every queued and going run stops (runs already landing finish). Answers with the ids stopped.",
  request: NoRequestSchema,
  response: z.object({ ok: z.literal(true), stopped: z.array(RunIdSchema) }),
});

export const ReorderRunsRequestSchema = z.object({
  ids: z
    .array(RunIdSchema)
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, "each run once"),
});

export const reorderRunsCommand = defineCommand({
  name: "runs.reorder",
  group: "runs",
  method: "POST",
  path: "/api/runs/reorder",
  summary: "Move queued runs to the front of the queue, in the order given. 409 not-queued when one is not queued (nothing moves).",
  request: ReorderRunsRequestSchema,
  response: z.object({ ok: z.literal(true), queued: z.array(RunIdSchema) }),
});

export const runInLaneCommand = defineCommand({
  name: "runs.runInLane",
  group: "runs",
  method: "POST",
  path: "/api/runs/run-in-lane",
  summary:
    "Run a queued run that waits on another run's files now, in its own worktree lane; it lands after. 404 not-found, 409 no-lane (not waiting on a run, lanes off in Settings, or every lane in use).",
  request: z.object({ id: RunIdSchema }),
  response: z.object({ ok: z.literal(true), run: RunRecordSchema }),
});

export const EditQueuedRunRequestSchema = z
  .object({
    id: RunIdSchema,
    prompt: z
      .string()
      .max(100_000)
      .refine((s) => s.trim() !== "", "a prompt")
      .optional(),
    /** The new ceiling; `null` takes it off. */
    budget: RunBudgetSchema.nullable().optional(),
  })
  .refine((b) => b.prompt !== undefined || b.budget !== undefined, "a prompt or a budget to change");

export const editQueuedRunCommand = defineCommand({
  name: "runs.edit",
  group: "runs",
  method: "POST",
  path: "/api/runs/edit",
  summary: "Edit a queued run before it starts: its prompt, its budget (null: none). 404 not-found, 409 not-queued (nothing changes).",
  request: EditQueuedRunRequestSchema,
  response: z.object({ ok: z.literal(true), run: RunRecordSchema }),
});

/** What `runs.pause` and `runs.resume` answer: the queue as it is now. */
const QueueStateResponseSchema = z.object({ ok: z.literal(true), paused: z.boolean(), queued: z.array(RunIdSchema) });

export const pauseQueueCommand = defineCommand({
  name: "runs.pause",
  group: "runs",
  method: "POST",
  path: "/api/runs/pause",
  summary: "Pause the queue: queued runs wait (going runs go on and land) until runs.resume.",
  request: NoRequestSchema,
  response: QueueStateResponseSchema,
});

export const resumeQueueCommand = defineCommand({
  name: "runs.resume",
  group: "runs",
  method: "POST",
  path: "/api/runs/resume",
  summary: "Resume the queue: queued runs start again, in order.",
  request: NoRequestSchema,
  response: QueueStateResponseSchema,
});

/** The queue changed: the queued ids, in the order they will start, and whether it is paused. */
export const RunQueueEventSchema = z.object({
  type: z.literal("runs.queue"),
  queued: z.array(RunIdSchema),
  paused: z.boolean(),
});
export type RunQueueEvent = z.infer<typeof RunQueueEventSchema>;

export const runQueueCommands = [
  enqueueRunsCommand,
  cancelRunCommand,
  stopAllRunsCommand,
  reorderRunsCommand,
  runInLaneCommand,
  editQueuedRunCommand,
  pauseQueueCommand,
  resumeQueueCommand,
] as const;

/** The queue commands the daemon serves (`COMMANDS`): all of {@link runQueueCommands}. */
export const daemonRunQueueCommands = runQueueCommands;
