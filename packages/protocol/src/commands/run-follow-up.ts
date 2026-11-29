/**
 * Follow up on a run (#197, master doc › Agentic features › "Many prompts" › Follow up on a run; AG-Runtime "Life of a
 * run"): the designer replies to a finished run ("tighter", "now the footer too") and it continues as a new run that
 * follows the first and lands as its own step.
 *
 * - `runs.followUp { runId, prompt, marks?, mentions? }` answers with the new run. It inherits the parent's targets,
 *   scope, author (agent, model) and lane; its base is the parent's landed head, or its head ref after `conflict` or
 *   `stopped`. A follow-up to a run that is still going is `queued` behind it. 404 `not-found`; 409 `not-followable`
 *   for a run that failed with nothing to build on.
 * - The run record (`docs/architecture.md`, `../run.ts`) gains `parentRunId`, and the `run.*` events of a follow-up
 *   carry it so the Runs dock can thread them.
 *
 * `followUpRunCommand` joins `COMMANDS` (and `runsCommands`) with its route, once the run scheduler (#13) serves run
 * records; `commands.test.ts` holds every listed command to a route the CLI serves. Core's planner is
 * `planFollowUp` (`packages/core/src/agent/follow-up.ts`).
 */

import { z } from "zod";
import { DrawnMarkSchema, MAX_DRAWN_MARKS } from "./agent-edit.js";
import { defineCommand } from "./command.js";
import { RunIdSchema } from "./runs.js";
import { MentionRefsSchema, RunRecordSchema } from "../run.js";

export const FollowUpRunRequestSchema = z.object({
  runId: RunIdSchema,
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
    run: RunRecordSchema.extend({ parentRunId: RunIdSchema }),
  }),
});
