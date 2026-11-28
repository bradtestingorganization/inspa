/**
 * The run record's fields (docs/architecture.md › Agents, master doc › AG-Runtime › "The run record"), as they land.
 * The whole record (`id, sessionId, author, prompt, targets, scope, lane, base, head, state, budget, usage,
 * needsApproval`) comes with the run scheduler; until then its fields are defined here one by one, so the
 * scheduler builds on them instead of a second copy.
 */

import { z } from "zod";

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
