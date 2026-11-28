/**
 * Follow up on a run (#197, master doc › Agentic features › "Many prompts" › Follow up on a run; AG-Runtime "Life of a
 * run"): the designer replies to a finished run ("tighter", "now the footer too") and it continues as a new run that
 * follows the first and lands as its own step.
 *
 * - `runs.followUp { runId, prompt, marks?, mentions? }` answers with the new run. It inherits the parent's targets,
 *   scope, author (agent, model) and lane; its base is the parent's landed head, or its head ref after `conflict` or
 *   `stopped`. A follow-up to a run that is still going is `queued` behind it. 404 `not-found`; 409 `not-followable`
 *   for a run that failed with nothing to build on.
 * - The run record (`docs/architecture.md`) gains `parentRunId`, and the `run.*` events of a follow-up carry it so the
 *   Runs dock can thread them.
 *
 * `followUpRunCommand` joins `COMMANDS` (and `runsCommands`) with its route, once the run scheduler (#13) serves run
 * records; `commands.test.ts` holds every listed command to a route the CLI serves. Core's planner is
 * `planFollowUp` (`packages/core/src/agent/follow-up.ts`).
 */

import { z } from "zod";
import { DrawnMarkSchema, AgentUsageSchema, MAX_DRAWN_MARKS } from "./agent-edit.js";
import { defineCommand } from "./command.js";
import { NeedsApprovalSchema } from "./runs.js";

/** A run id: the edit's `jobId`. */
export const RunIdRefSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/);

/** A run's states (`docs/architecture.md`, run record). */
export const RunStateSchema = z.enum(["queued", "waiting", "running", "landing", "landed", "conflict", "failed", "stopped"]);

/** What `@name` mentions in a prompt resolved to (core `MentionRefs`). */
export const MentionRefsSchema = z.object({
  tokens: z.array(z.object({ name: z.string(), value: z.string(), file: z.string().optional() })),
  components: z.array(z.object({ name: z.string(), file: z.string(), line: z.number().int().positive().optional() })),
});

/** Who asked for a run and what ran it. */
export const RunAuthorSchema = z.object({
  person: z.string().optional(),
  agent: z.string(),
  model: z.string().optional(),
});

/** The run record (`docs/architecture.md`, Agents: runs, leases and lanes). */
export const RunRecordSchema = z.object({
  id: RunIdRefSchema,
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
  budget: z.object({ tokens: z.number().int().nonnegative().optional(), usd: z.number().nonnegative().optional() }).optional(),
  usage: AgentUsageSchema.optional(),
  needsApproval: NeedsApprovalSchema.optional(),
  /** Follow up on a run: the run this one follows. */
  parentRunId: RunIdRefSchema.optional(),
});

export const FollowUpRunRequestSchema = z.object({
  runId: RunIdRefSchema,
  prompt: z.string().refine((s) => s.trim() !== "", "a prompt"),
  marks: z.array(DrawnMarkSchema).max(MAX_DRAWN_MARKS).optional(),
  mentions: MentionRefsSchema.optional(),
});

export const followUpRunCommand = defineCommand({
  name: "runs.followUp",
  group: "runs",
  method: "POST",
  path: "/api/runs/follow-up",
  summary:
    "Reply to a run: a new run that follows it, with its targets, scope, author and lane, based on its landed head. Queued while the parent is still going. 404 not-found, 409 not-followable.",
  request: FollowUpRunRequestSchema,
  response: z.object({
    ok: z.literal(true),
    run: RunRecordSchema.extend({ parentRunId: RunIdRefSchema }),
  }),
});
