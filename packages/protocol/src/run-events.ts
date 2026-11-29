/**
 * Run events (#314, master doc › Canvas screens › E00 Editor overhaul and C05 Agent, PANEL-Actions › P0-6 "dollars
 * per run beside every run"): what the daemon tells the editor about each agent run, so the run cards above the
 * command bar and the inspector's run view can show its step, its agent and what it has cost so far.
 *
 * A card reads "Overdue rows louder · $0.04 / Claude Code · InvoiceTable.tsx · step 2 of 3"; a queued one "Waiting:
 * Maya's run holds StatusPill"; a run over several targets "3 landed · 1 needs you". The inspector adds the plan (done,
 * now, next) and "This run $0.04 · Today $1.12 of $5.00 cap".
 *
 * Four events, each about one run (`runId`), each with its time and, for a follow-up, `parentRunId` (#197):
 * - `run.created`: a run exists: its prompt, author (person, agent, model), targets and plan, and where it starts
 *   (`queued` behind a lease, `waiting`, or `running`).
 * - `run.state`: it moved to another run state (`docs/architecture.md`, run record). `needsApproval` marks a run held
 *   for the designer (ask first, #142); the card's "needs you" comes from it, never from the state value alone.
 * - `run.progress`: where it is: the plan step it is on (`step 2 of 3`), how many of its parts are done, the file it
 *   is in now and what it is doing ("Editing InvoiceTable.tsx").
 * - `run.cost`: what it has cost so far (`usage`, the whole run's total up to now, not a delta) and, when the daemon
 *   keeps a daily total, today's spend against the cap. A cost the provider did not report stays absent, never 0.
 *
 * {@link RunCardSchema} is one run as its card shows it: the fold of its events. Only the shapes live here; how the
 * events are made and folded is the engine's (`@inspa/core` `editRunEvents` and `applyRunEvent`).
 */

import { z } from "zod";
import { AgentUsageSchema } from "./commands/agent-edit.js";
import { RunAuthorSchema, RunIdRefSchema, RunStateSchema } from "./commands/run-follow-up.js";
import { NeedsApprovalSchema } from "./commands/runs.js";

/** The most plan steps a run shows (core's planner keeps at most 12). */
export const MAX_RUN_PLAN_STEPS = 12;
/** The most targets a run card keeps (a multi-selection edit takes 20 elements). */
export const MAX_RUN_TARGETS = 20;
/** How long a card's one-line texts may be; the engine cuts longer ones with "…". */
export const MAX_RUN_LINE = 200;

/** One line of text for a card: not blank, no line break. */
const LineSchema = z
  .string()
  .max(MAX_RUN_LINE)
  .refine((s) => s.trim() !== "" && !/[\r\n]/.test(s), "one line, not blank");

/** The states a run can start in. */
export const RunStartStateSchema = z.enum(["queued", "waiting", "running"]);

/** States a run has ended in. */
export const ENDED_RUN_STATES = ["landed", "failed", "stopped"] as const satisfies readonly z.infer<typeof RunStateSchema>[];

/** The plan step a run is on: `n` of `of`, 1-based, with the step's own words when known. */
export const RunStepSchema = z
  .object({
    n: z.number().int().positive(),
    of: z.number().int().positive().max(MAX_RUN_PLAN_STEPS),
    title: LineSchema.optional(),
  })
  .refine((s) => s.n <= s.of, "step n of at most `of`");

/**
 * A run made of parts that go at the same time (a multi-file multi-selection, one prompt over several screens): how
 * many there are, and how many are done and failed. Not steps: parts finish in any order.
 */
export const RunPartsSchema = z
  .object({
    of: z.number().int().positive(),
    done: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  })
  .refine((p) => p.done + p.failed <= p.of, "done and failed add up to at most `of`");

/** What a queued run waits for: who holds the lease (`Maya`, `Claude Code`) and on what (`StatusPill`). */
export const RunWaitSchema = z.object({
  /** The run that holds it, when it is a run. */
  runId: RunIdRefSchema.optional(),
  holder: LineSchema,
  scope: LineSchema,
});

/** Today's agent spend on this machine, in dollars, and the daily cap when one is set. */
export const RunSpendSchema = z.object({
  usd: z.number().nonnegative(),
  capUsd: z.number().positive().optional(),
});

const RunEventBase = {
  runId: RunIdRefSchema,
  /** ISO timestamp. */
  at: z.string().min(1),
  /** A follow-up (#197): the run it follows. */
  parentRunId: RunIdRefSchema.optional(),
};

export const RunCreatedEventSchema = z.object({
  type: z.literal("run.created"),
  ...RunEventBase,
  prompt: z.string().refine((s) => s.trim() !== "", "a prompt"),
  author: RunAuthorSchema,
  state: RunStartStateSchema,
  /** The elements asked about, `file:line[:col]`. */
  targets: z.array(z.string().min(1)).max(MAX_RUN_TARGETS).optional(),
  /** The plan's steps, in order (Plan first, #736), when the run has one. */
  plan: z.array(LineSchema).min(1).max(MAX_RUN_PLAN_STEPS).optional(),
  /** With `queued`: what it waits for. */
  waitingOn: RunWaitSchema.optional(),
});

export const RunStateEventSchema = z.object({
  type: z.literal("run.state"),
  ...RunEventBase,
  state: RunStateSchema,
  /** With `queued`: what it waits for now. */
  waitingOn: RunWaitSchema.optional(),
  /** Held for the designer (ask first): why, and where its step is kept. */
  needsApproval: NeedsApprovalSchema.optional(),
  /** The run's own short title once it has one (the agent's headline): the card shows it instead of the prompt. */
  headline: LineSchema.optional(),
  /** With `failed` or `stopped`: why, in a sentence. */
  message: z.string().max(1000).optional(),
});

export const RunProgressEventSchema = z.object({
  type: z.literal("run.progress"),
  ...RunEventBase,
  step: RunStepSchema.optional(),
  parts: RunPartsSchema.optional(),
  /** The file it is in now, root-relative. */
  file: z.string().min(1).optional(),
  /** What it is doing now: "Editing InvoiceTable.tsx". */
  activity: LineSchema.optional(),
});

export const RunCostEventSchema = z.object({
  type: z.literal("run.cost"),
  ...RunEventBase,
  /** The run's usage so far: the total, not what changed since the last event. */
  usage: AgentUsageSchema,
  today: RunSpendSchema.optional(),
});

/** One run event, as the daemon sends it on the event socket. */
export const RunEventSchema = z.discriminatedUnion("type", [RunCreatedEventSchema, RunStateEventSchema, RunProgressEventSchema, RunCostEventSchema]);
export type RunEvent = z.infer<typeof RunEventSchema>;

/** The run event types, in the order a run sends them first. */
export const RUN_EVENT_TYPES = ["run.created", "run.state", "run.progress", "run.cost"] as const satisfies readonly RunEvent["type"][];

/** One run as its card and the inspector show it: the fold of its events. */
export const RunCardSchema = z.object({
  id: RunIdRefSchema,
  parentRunId: RunIdRefSchema.optional(),
  prompt: z.string(),
  headline: LineSchema.optional(),
  author: RunAuthorSchema,
  state: RunStateSchema,
  targets: z.array(z.string()).optional(),
  plan: z.array(LineSchema).optional(),
  step: RunStepSchema.optional(),
  parts: RunPartsSchema.optional(),
  file: z.string().optional(),
  activity: LineSchema.optional(),
  waitingOn: RunWaitSchema.optional(),
  needsApproval: NeedsApprovalSchema.optional(),
  usage: AgentUsageSchema.optional(),
  today: RunSpendSchema.optional(),
  message: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type RunCard = z.infer<typeof RunCardSchema>;
