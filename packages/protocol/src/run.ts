/**
 * The run record (master doc › AG-Runtime › "The run record"): `id, sessionId, author, prompt, targets, marks,
 * mentions, scope, lane, base, head, state, budget, usage, needsApproval`, plus the fields that came with later slices
 * (`parentRunId`, `stopReason`) and what the run scheduler records on each run (`reads`, `landed`, `conflict`,
 * `question`, `failure`, `heldStep`, `error`, `merge`, `waitingOn` and its times). Core's run scheduler
 * (`packages/core/src/agent/scheduler.ts`) types its records as `z.infer<typeof RunRecordSchema>` (#1287), so a field
 * it adds lands here first and the editor and MCP clients can check what the daemon sends.
 *
 * The run id is `RunIdSchema` (commands/runs.ts), the one schema for it; the record's own field schemas live here,
 * with the card parts it shares with the run events (`./run-events.ts`): the wait, the question and the merge.
 */

import { z } from "zod";
import { AgentUsageSchema, DrawnMarkSchema, MAX_DRAWN_MARKS } from "./commands/agent-edit.js";
import { NeedsApprovalSchema, RunFailureSchema, RunIdSchema, RunQuestionIdSchema } from "./commands/runs.js";
import { SourceLocationSchema } from "./commands/shapes.js";

/** How long a card's one-line texts may be; the engine cuts longer ones with "…". */
export const MAX_RUN_LINE = 200;

/** One line of text for a run card: not blank, no line break. */
export const RunLineSchema = z
  .string()
  .max(MAX_RUN_LINE)
  .refine((s) => s.trim() !== "" && !/[\r\n]/.test(s), "one line, not blank");
const LineSchema = RunLineSchema;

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

/** What a queued run waits for: who holds the lease (`Maya`, `Claude Code`) and on what (`StatusPill`). */
export const RunWaitSchema = z.object({
  /** The run that holds it, when it is a run. */
  runId: RunIdSchema.optional(),
  holder: LineSchema,
  scope: LineSchema,
});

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

/**
 * The sandbox a run asks for (#240, master doc › PANEL-Actions › P0-4 "Safe guest runs"). `guest`: a guest of a
 * shared session asked for it, so it runs on the host's machine with edit tools only (no shell, network or env),
 * never touching secret files; an agent that can't sandbox it refuses the run. Absent: the host's own run.
 * Same values as core's `RunSandbox` (`guest-sandbox.ts`).
 */
export const RunSandboxSchema = z.enum(["guest"]);
export type RunSandbox = z.infer<typeof RunSandboxSchema>;

/** The run record's `sandbox` field, optional like every field the host's own runs leave out. */
export const RunSandboxFieldShape = { sandbox: RunSandboxSchema.optional() };

/** A run's states (master doc › AG-Runtime › "The run record"). */
export const RunStateSchema = z.enum(["queued", "waiting", "running", "landing", "landed", "conflict", "failed", "stopped"]);

/** What `@name` mentions in a prompt resolved to (core `MentionRefs`). */
export const MentionRefsSchema = z.object({
  tokens: z.array(z.object({ name: z.string(), value: z.string(), file: z.string().optional() })),
  components: z.array(z.object({ name: z.string(), file: z.string(), line: z.number().int().positive().optional() })),
});

/** A run's ceiling (#14): tokens are `inputTokens + outputTokens`, dollars `costUsd` when the provider reports it. */
export const RunBudgetSchema = z.object({ tokens: z.number().int().nonnegative().optional(), usd: z.number().nonnegative().optional() });

/** Why a run was `stopped`: `budget` when it reached its ceiling (#14). Absent when a person stopped it. */
export const RunStopReasonSchema = z.enum(["budget"]);

/** Who asked for a run and what ran it. */
export const RunAuthorSchema = z.object({
  person: z.string().optional(),
  agent: z.string(),
  model: z.string().optional(),
});

/** How a landed run reached the session: fast-forward when the session had not moved since its base, else a merge. */
export const RunLandingSchema = z.object({
  /** The session step it became. */
  step: z.number().int().nonnegative(),
  sha: z.string().min(1),
  how: z.enum(["fast-forward", "merge"]),
});

/** The run record (master doc › AG-Runtime › "The run record"; runs, leases and lanes). */
export const RunRecordSchema = z.object({
  id: RunIdSchema,
  sessionId: z.string().optional(),
  author: RunAuthorSchema,
  prompt: z.string(),
  /** The elements asked about, `file:line[:col]`. */
  targets: z.array(z.string()),
  marks: z.array(DrawnMarkSchema).max(MAX_DRAWN_MARKS),
  mentions: MentionRefsSchema.optional(),
  scope: z.object({ files: z.array(z.string()), elements: z.array(z.string()) }),
  /** `main` (the one working tree), or the absolute path of the run's worktree lane. */
  lane: z.string(),
  /** The session commit it starts from; absent while a follow-up waits for its parent. */
  base: z.string().optional(),
  /** The tip of `refs/inspa/runs/<id>`. */
  head: z.string().optional(),
  state: RunStateSchema,
  budget: RunBudgetSchema.optional(),
  usage: AgentUsageSchema.optional(),
  needsApproval: NeedsApprovalSchema.optional(),
  /** Follow up on a run: the run this one follows. */
  parentRunId: RunIdSchema.optional(),
  /** For a `stopped` run, why. */
  stopReason: RunStopReasonSchema.optional(),
  /** Files it only reads (a shared lease), root-relative. */
  reads: z.array(z.string()).optional(),
  /** Once `landed`: the session step it became and how. Absent for a run that changed nothing. */
  landed: RunLandingSchema.optional(),
  /** For `conflict`: the files both the session and the run changed. */
  conflict: z.object({ files: z.array(z.string()) }).optional(),
  /** While `waiting`: the question it asked (RN-6), until it is answered. */
  question: RunQuestionSchema.optional(),
  /** For `failed` when its work threw: the step held back and the choices (RN-10). */
  failure: RunFailureSchema.optional(),
  /** For `failed` when its work threw: the held-back step's commit on `refs/inspa/held-steps/<id>`; absent when it changed nothing. */
  heldStep: z.string().optional(),
  /** Why it `failed` or was `stopped`. */
  error: z.string().optional(),
  /** For `conflict`: both versions of the element the run and the session clashed on (RN-7); absent when they could not be read. */
  merge: RunMergeSchema.optional(),
  /**
   * What it waits for (RN-3 Waiting card): while `queued` because another run holds (or is about to hold) its files, and
   * while `running` in a lane whose work is done and waits for the holder's lease to land. Absent while it waits only
   * for a free slot, and once it goes.
   */
  waitingOn: RunWaitSchema.optional(),
  /** ISO time it was asked for. */
  queuedAt: z.string().min(1),
  /** ISO time it started (took its lease). */
  startedAt: z.string().optional(),
  /** ISO time it ended. */
  endedAt: z.string().optional(),
});

/** Who asked for a run and what ran it. */
export type RunAuthor = z.infer<typeof RunAuthorSchema>;
/** A run's state. */
export type RunState = z.infer<typeof RunStateSchema>;
/** The run record: the one type for it (the scheduler's records, the daemon's answers). */
export type RunRecord = z.infer<typeof RunRecordSchema>;
