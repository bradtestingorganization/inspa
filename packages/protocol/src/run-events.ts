/**
 * Run events (#314, master doc › Canvas screens › E00 Editor overhaul and C05 Agent, PANEL-Actions › P0-6 "dollars
 * per run beside every run"): what the daemon tells the editor about each agent run, so the run cards above the
 * command bar and the inspector's run view can show its step, its agent and what it has cost so far.
 *
 * A card reads "Overdue rows louder · $0.04 / Claude Code · InvoiceTable.tsx · step 2 of 3"; a queued one "Waiting:
 * Maya's run holds StatusPill"; a run over several targets "3 landed · 1 needs you". The inspector adds the plan (done,
 * now, next) and "This run $0.04 · Today $1.12 of $5.00 cap".
 *
 * Five events, each about one run (`runId`), each with its time and, for a follow-up, `parentRunId` (#197):
 * - `run.created`: a run exists: its prompt, author (person, agent, model), targets and plan, and where it starts
 *   (`queued` behind a lease, `waiting`, or `running`).
 * - `run.state`: it moved to another run state (`docs/architecture.md`, run record). `needsApproval` marks a run held
 *   for the designer (ask first, #142); the card's "needs you" comes from it, never from the state value alone.
 * - `run.progress`: where it is: the plan step it is on (`step 2 of 3`), how many of its parts are done, the file it
 *   is in now and what it is doing ("Editing InvoiceTable.tsx").
 * - `run.cost`: what it has cost so far (`usage`, the whole run's total up to now, not a delta) and, when the daemon
 *   keeps a daily total, today's spend against the cap. A cost the provider did not report stays absent, never 0.
 * - `run.check` (#444, master doc › E15 › RN-11, RN-12): the check pass looked at a step (`check`, with its on-system
 *   score). `retrying` when it failed and the agent is sent back once; `marked` when the step lands still failing.
 *
 * The cards that need the designer (#443, master doc › Canvas screens › E11 Runs › RN-5, RN-6, RN-7, RN-10):
 * - RN-5 Approval: `run.state { waiting, needsApproval }`, whose `needsApproval` says why and what would change
 *   (files, new dependencies, locked elements, the step, a summary); a guest's run adds `guest` (who, which sandbox).
 *   Answered by `runs.approve` / `runs.reject`.
 * - RN-6 Question: `run.question` (from the agent's `ask_designer` tool): the text, quick answers and the element it
 *   is about. The run is `waiting` and never guesses past it; answered by `runs.answer`.
 * - RN-7 Merge: `run.state { conflict, merge }`: both versions of the element side by side (who, source snippet,
 *   location). Never a silent overwrite; answered by `runs.resolve { kind: "merge" }`.
 * - RN-10 Failure: `run.state { failed, failure }`: the step held back (the session never moves onto broken code),
 *   the error, whether the agent already tried one fix, and the choices; answered by `runs.resolve { kind: "failure" }`.
 *
 * {@link RunCardSchema} is one run as its card shows it: the fold of its events. Only the shapes live here; how the
 * events are made and folded is the engine's (`@inspa/core` `editRunEvents` and `applyRunEvent`).
 */

import { z } from "zod";
import { AgentUsageSchema } from "./commands/agent-edit.js";
import { NeedsApprovalSchema, RunFailureChoiceSchema, RunIdSchema, RunQuestionIdSchema } from "./commands/runs.js";
import { SourceLocationSchema } from "./commands/shapes.js";
import { RunAuthorSchema, RunSandboxSchema, RunStateSchema } from "./run.js";
import { CheckResultSchema, MAX_CHECK_ATTEMPTS, OnSystemScoreSchema } from "./check.js";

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
  runId: RunIdSchema.optional(),
  holder: LineSchema,
  scope: LineSchema,
});

/** Today's agent spend on this machine, in dollars, and the daily cap when one is set. */
export const RunSpendSchema = z.object({
  usd: z.number().nonnegative(),
  capUsd: z.number().positive().optional(),
});

/** The most quick answers a question offers as buttons. */
export const MAX_QUICK_ANSWERS = 6;
/** The longest source snippet a merge card shows for one version. */
export const MAX_MERGE_SNIPPET = 20_000;

/** Text of a few sentences: not blank. */
const TextSchema = (max: number) =>
  z
    .string()
    .max(max)
    .refine((s) => s.trim() !== "", "not blank");

/** A guest's run (PP-8, #240): who asked, and the sandbox it runs in. The approval card shows both. */
export const RunGuestSchema = z.object({
  person: LineSchema,
  sandbox: RunSandboxSchema,
});
export type RunGuest = z.infer<typeof RunGuestSchema>;

/** What a run asks the designer (RN-6, MCP `ask_designer`): the run waits for the answer. */
export const RunQuestionSchema = z.object({
  questionId: RunQuestionIdSchema,
  text: TextSchema(1000),
  /** Shown as buttons beside the answer field: "Every tab", "Only All". */
  quickAnswers: z.array(LineSchema).max(MAX_QUICK_ANSWERS).optional(),
  /** The element it is about, `file:line[:col]`, when it is about one. */
  target: SourceLocationSchema.optional(),
});

/** One side of a merge card: whose change it is and the element's source as that change has it. */
export const RunMergeVersionSchema = z.object({
  /** "Yours", "Maya's". */
  who: LineSchema,
  /** The run that made it, when a run did. */
  runId: RunIdSchema.optional(),
  source: z.string().max(MAX_MERGE_SNIPPET),
  location: SourceLocationSchema,
});

/** Two changes clashed on one element (RN-7): both versions, so the designer picks; never a silent overwrite. */
export const RunMergeSchema = z.object({
  /** The element's name: "StatusPill". */
  element: LineSchema,
  ours: RunMergeVersionSchema,
  theirs: RunMergeVersionSchema,
});

/** A step that broke the build (RN-10): held back from the session, with the error. */
export const RunFailureSchema = z.object({
  /** The plan step held back, 1-based. */
  step: z.number().int().positive(),
  error: z.object({
    /** "TypeError". */
    kind: LineSchema.optional(),
    message: TextSchema(2000),
    /** Where it broke: `InvoiceTable.tsx:42`. */
    location: SourceLocationSchema.optional(),
  }),
  /** The agent already tried one fix itself (Simple says so). */
  triedFix: z.boolean(),
  /** What the card offers; `retry-from-last-good` only when an earlier step landed. */
  choices: z
    .array(RunFailureChoiceSchema)
    .min(1)
    .refine((c) => new Set(c).size === c.length, "each choice once"),
  /** Where the held step is kept (`refs/inspa/held-steps/<id>`, core `heldStepRef`), when it is. */
  ref: z.string().min(1).optional(),
});

const RunEventBase = {
  runId: RunIdSchema,
  /** ISO timestamp. */
  at: z.string().min(1),
  /** A follow-up (#197): the run it follows. */
  parentRunId: RunIdSchema.optional(),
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

export const RunStateEventSchema = z
  .object({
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
    /** A guest's run (PP-8): the approval card names the guest and the sandbox. */
    guest: RunGuestSchema.optional(),
    /** With `conflict`: both versions (RN-7). */
    merge: RunMergeSchema.optional(),
    /** With `failed`: the step held back and the choices (RN-10). */
    failure: RunFailureSchema.optional(),
  })
  .refine((e) => e.merge === undefined || e.state === "conflict", { message: "merge only with conflict", path: ["merge"] })
  .refine((e) => e.failure === undefined || e.state === "failed", { message: "failure only with failed", path: ["failure"] });

/** The run asks the designer and waits (RN-6); it never guesses past the question. */
export const RunQuestionEventSchema = z.object({
  type: z.literal("run.question"),
  ...RunEventBase,
  ...RunQuestionSchema.shape,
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

export const RunCheckEventSchema = z
  .object({
    type: z.literal("run.check"),
    ...RunEventBase,
    check: CheckResultSchema,
    /** The look failed and the agent is sent back once with the findings (attempt 1 only). */
    retrying: z.literal(true).optional(),
    /** The step lands still failing. */
    marked: z.literal(true).optional(),
  })
  .refine((e) => !e.retrying || (e.check.attempt === 1 && !e.check.passed), "retrying after a failed first look")
  .refine((e) => !e.marked || !e.check.passed, "marked only when it fails");

/** One run event, as the daemon sends it on the event socket. */
export const RunEventSchema = z.discriminatedUnion("type", [
  RunCreatedEventSchema,
  RunStateEventSchema,
  RunProgressEventSchema,
  RunCostEventSchema,
  RunQuestionEventSchema,
  RunCheckEventSchema,
]);
export type RunEvent = z.infer<typeof RunEventSchema>;

/** The run event types, in the order a run sends them first. */
export const RUN_EVENT_TYPES = [
  "run.created",
  "run.state",
  "run.progress",
  "run.cost",
  "run.question",
  "run.check",
] as const satisfies readonly RunEvent["type"][];

/** The last check of a run, as its card shows it: "Checked" or "Needs a look", and the retry. */
export const RunCardCheckSchema = z.object({
  attempt: z.number().int().min(1).max(MAX_CHECK_ATTEMPTS),
  passed: z.boolean(),
  /** How many blocking findings it had. */
  blocking: z.number().int().nonnegative(),
  retrying: z.literal(true).optional(),
  marked: z.literal(true).optional(),
});

/** One run as its card and the inspector show it: the fold of its events. */
export const RunCardSchema = z.object({
  id: RunIdSchema,
  parentRunId: RunIdSchema.optional(),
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
  guest: RunGuestSchema.optional(),
  /** The question it waits on, until it is answered (the run leaves `waiting`). */
  question: RunQuestionSchema.optional(),
  merge: RunMergeSchema.optional(),
  failure: RunFailureSchema.optional(),
  usage: AgentUsageSchema.optional(),
  today: RunSpendSchema.optional(),
  /** The check pass's last look (#444). */
  check: RunCardCheckSchema.optional(),
  /** RN-12: the run's on-system score so far, summed over its checked steps. */
  score: OnSystemScoreSchema.optional(),
  message: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type RunCard = z.infer<typeof RunCardSchema>;
