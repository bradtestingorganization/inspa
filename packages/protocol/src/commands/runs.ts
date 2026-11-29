/**
 * Commands: agent runs held for approval (#142, master doc › Agentic features › Staying in control › Ask first; the
 * run record's `needsApproval`). A run over the designer's ask-first rules (`approval` in the controls: more than
 * `maxFiles` files, a new dependency, a locked element; with `visualOnly` on, a change to behaviour, #239) does not
 * land: its step is kept on `refs/inspa/runs/<id>` and the files stay as they were. The edit's `done` event (and its JSON answer) carries `needsApproval`.
 *
 * - `GET /api/runs/held`: the runs waiting, oldest first.
 * - `POST /api/runs/approve { id }`: write the step back to the files and record it as a session step. 404
 *   `not-found`; 409 `conflict` (with `files`) when one of its files changed since, and nothing is written; 409 `busy`
 *   while an edit or a history action runs.
 * - `POST /api/runs/reject { id }`: drop it; the files are not touched. 404 `not-found`.
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

/** Why a run stopped for approval (core `AskFirstReason`). */
export const AskFirstReasonSchema = z.enum(["files", "dependency", "locked", "behaviour"]);

/** The ask-first rules in the designer controls (core `AskFirstRules`). */
export const AskFirstRulesSchema = z.object({
  /** More files than this asks first; `0`: every run that changes a file. Core `MAX_ASK_FIRST_FILES` is 1000. */
  maxFiles: z.number().int().min(0).max(1000),
  newDependencies: z.boolean(),
  lockedElements: z.boolean(),
});

/** A run id: the edit's `jobId` (`refs/inspa/runs/<id>`). The one run id schema; the run record (`../run.ts`) uses it too. */
export const RunIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/);

/** The run record's `needsApproval` (core `NeedsApproval`), on the edit's `done` event and JSON answer. */
export const NeedsApprovalSchema = z.object({
  id: RunIdSchema,
  /** `refs/inspa/runs/<id>`. */
  ref: z.string(),
  reasons: z.array(AskFirstReasonSchema).min(1),
  maxFiles: z.number().int().min(0),
  /** Locked elements (`file:line`) the run changed. Reported, never silently kept. */
  locked: z.array(z.string()).optional(),
  /** Packages the run added to a `package.json`. */
  dependencies: z.array(z.string()).optional(),
});

/** A held run as listed (core `HeldRunInfo`, without the step it records once approved). */
export const HeldRunSchema = z.object({
  id: RunIdSchema,
  at: z.string(),
  prompt: z.string(),
  reasons: z.array(AskFirstReasonSchema),
  files: z.array(z.string()),
  locked: z.array(z.string()).optional(),
  dependencies: z.array(z.string()).optional(),
  summary: z.string().optional(),
});

export const listHeldRunsCommand = defineCommand({
  name: "runs.held",
  group: "runs",
  method: "GET",
  path: "/api/runs/held",
  summary: "The agent runs waiting for approval, oldest first.",
  request: NoRequestSchema,
  response: z.object({ runs: z.array(HeldRunSchema) }),
});

export const approveRunCommand = defineCommand({
  name: "runs.approve",
  group: "runs",
  method: "POST",
  path: "/api/runs/approve",
  summary: "Land a held run: its files are written and it becomes a session step. 404 not-found, 409 conflict or busy.",
  request: z.object({ id: RunIdSchema }),
  response: z.object({
    ok: z.literal(true),
    id: RunIdSchema,
    files: z.array(z.string()),
    /** The session step it became; absent without a session. */
    step: z.number().int().positive().optional(),
  }),
});

export const rejectRunCommand = defineCommand({
  name: "runs.reject",
  group: "runs",
  method: "POST",
  path: "/api/runs/reject",
  summary: "Drop a held run; the files are left as they are. 404 not-found.",
  request: z.object({ id: RunIdSchema }),
  response: z.object({ ok: z.literal(true), id: RunIdSchema }),
});

export const runsCommands = [listHeldRunsCommand, approveRunCommand, rejectRunCommand] as const;
