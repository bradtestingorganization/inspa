/**
 * The run record (docs/architecture.md › Agents, master doc › AG-Runtime › "The run record"): `id, sessionId, author,
 * prompt, targets, marks, mentions, scope, lane, base, head, state, budget, usage, needsApproval`, plus the fields
 * that came with later slices (`parentRunId`, `sandbox`). Core's run scheduler (`packages/core/src/agent/scheduler.ts`)
 * keeps records of this shape; core can't import this package yet, so it mirrors them by hand.
 *
 * The run id is `RunIdSchema` (commands/runs.ts), the one schema for it; the record's own field schemas live here.
 */

import { z } from "zod";
import { AgentUsageSchema, DrawnMarkSchema, MAX_DRAWN_MARKS } from "./commands/agent-edit.js";
import { NeedsApprovalSchema, RunIdSchema } from "./commands/runs.js";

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

/** A run's states (`docs/architecture.md`, run record). */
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

/** The run record (`docs/architecture.md`, Agents: runs, leases and lanes). */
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
  /** `main`, or a worktree lane's name. */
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
});
