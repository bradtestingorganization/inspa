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
 *
 * The cards that need the designer (#443, master doc › Canvas screens › E11 Runs › RN-6, RN-7, RN-10), served by the
 * CLI's run desk (`packages/cli/src/runs-desk.ts`):
 * - `POST /api/runs/answer { runId, questionId, answer }`: answer a run's `run.question`; the run waits until then.
 *   404 `not-found`, 409 `not-asked`.
 * - `POST /api/runs/resolve { kind, runId, choice }`: `merge` (a run in `conflict`: keep ours, keep theirs, combine,
 *   send back) or `failure` (a run that `failed`: fix, undo the step, retry from the last good step). 404
 *   `not-found`, 409 `not-conflict` / `not-failed` (no failure card: nothing was held back), or `not-offered` (a choice the card
 *   does not offer). `undo-step` drops the held step (its files are already back); `fix` and `retry-from-last-good` keep
 *   it for the run the editor starts next.
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";
import { SourceLocationSchema } from "./shapes.js";

/** Why a run stopped for approval (core `AskFirstReason`). */
export const AskFirstReasonSchema = z.enum(["files", "dependency", "locked", "behaviour", "shared"]);

/** A part of the app a change reaches in more than one place (core `SharedPart`). */
export const SharedPartSchema = z.object({
  name: z.string(),
  file: z.string(),
  /** How many places in the code use it. */
  places: z.number().int().min(0),
  /** The routes that show it. */
  pages: z.array(z.string()),
});

/** The answer to "Only here, or everywhere?". */
export const ReachSchema = z.enum(["here", "all"]);

/** The ask-first rules in the designer controls (core `AskFirstRules`). */
export const AskFirstRulesSchema = z.object({
  /** More files than this asks first; `0`: every run that changes a file. Core `MAX_ASK_FIRST_FILES` is 1000. */
  maxFiles: z.number().int().min(0).max(1000),
  newDependencies: z.boolean(),
  lockedElements: z.boolean(),
});

/** The composer's permission mode (E10 › CM-3e): Ask before edits, Visual only, Auto. */
export const RunModeSchema = z.enum(["ask", "visual", "auto"]);

/**
 * A run's leash (#1009, E10 › CM-3e): sent with `POST /api/edit` and `POST /api/variants` as `mode`, it overrides the
 * project's `.inspa/controls.json` for that run only and is never written to disk. A mode (core `leashFor`: `ask`
 * holds every run that changes a file, `visual` is Visual only with at most 5 files, `auto` drops the behaviour hold),
 * or the controls themselves; a field left out keeps the project's value.
 */
export const RunLeashSchema = z.union([
  RunModeSchema,
  z
    .object({
      visualOnly: z.boolean().optional(),
      approval: z.object({ maxFiles: AskFirstRulesSchema.shape.maxFiles }).strict().optional(),
    })
    .strict(),
]);

/** A run id: the edit's `jobId` (`refs/inspa/runs/<id>`). The one run id schema; the run record (`../run.ts`) uses it too. */
export const RunIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/);

/** A chat of a design (`./chats.ts`). It is also its file name, so nothing else is let through. */
export const ChatIdSchema = z.string().regex(/^c[0-9a-f]{12}$/);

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
  /** Shared parts it changes everywhere, the widest first: "Only here, or everywhere?". */
  shared: z.array(SharedPartSchema).optional(),
  /** It was asked to change only one place, and still changed the shared part. */
  onlyHere: z.boolean().optional(),
  /** What would change if it lands (RN-5 "See the change"): the files, root-relative. */
  files: z.array(z.string().min(1)).optional(),
  /** The held change in a sentence: "Sort overdue invoices first, in useInvoices.ts." */
  summary: z.string().max(1000).optional(),
  /** The plan step it holds (RN-5 "Allow step 3"), 1-based, when the run has a plan. */
  step: z.number().int().positive().optional(),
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
  shared: z.array(SharedPartSchema).optional(),
  onlyHere: z.boolean().optional(),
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

/** A question's id, unique within its run. */
export const RunQuestionIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);

/** The designer's answer to a run's question (RN-6): a quick answer's words or what they typed. */
export const AnswerRunRequestSchema = z.object({
  runId: RunIdSchema,
  questionId: RunQuestionIdSchema,
  answer: z
    .string()
    .max(2000)
    .refine((s) => s.trim() !== "", "an answer"),
});

export const answerRunCommand = defineCommand({
  name: "runs.answer",
  group: "runs",
  method: "POST",
  path: "/api/runs/answer",
  summary: "Answer the question a waiting run asked (ask_designer); the run goes on. 404 not-found, 409 not-asked.",
  request: AnswerRunRequestSchema,
  response: z.object({ ok: z.literal(true), runId: RunIdSchema, questionId: RunQuestionIdSchema }),
});

/** What the designer picks on a merge card (RN-7). `combine`: an agent merges both; `send-back`: the run tries again. */
export const RunMergeChoiceSchema = z.enum(["keep-ours", "keep-theirs", "combine", "send-back"]);
/** What the designer picks on a failure card (RN-10). */
export const RunFailureChoiceSchema = z.enum(["fix", "undo-step", "retry-from-last-good"]);

/**
 * A step that failed (RN-10): held back from the session, with the error. On `run.state failed` and on the edit
 * stream's `error` (core `runEdit` holds the step back on `refs/inspa/held-steps/<id>` and puts the files back).
 */
export const RunFailureSchema = z.object({
  /** The plan step held back, 1-based. */
  step: z.number().int().positive(),
  error: z.object({
    /** "TypeError". */
    kind: z
      .string()
      .max(200)
      .refine((s) => s.trim() !== "" && !/[\r\n]/.test(s), "one line, not blank")
      .optional(),
    message: z
      .string()
      .max(2000)
      .refine((s) => s.trim() !== "", "not blank"),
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
  /** Where the held step is kept (`refs/inspa/held-steps/<id>`), when it is. */
  ref: z.string().min(1).optional(),
});

/** One pick on a merge card (a run in `conflict`) or a failure card (a run that `failed`). */
export const ResolveRunRequestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("merge"), runId: RunIdSchema, choice: RunMergeChoiceSchema }),
  z.object({ kind: z.literal("failure"), runId: RunIdSchema, choice: RunFailureChoiceSchema }),
]);

export const resolveRunCommand = defineCommand({
  name: "runs.resolve",
  group: "runs",
  method: "POST",
  path: "/api/runs/resolve",
  summary: "Pick on a run's merge or failure card. 404 not-found, 409 not-conflict / not-failed or a choice the card does not offer.",
  request: ResolveRunRequestSchema,
  response: z.object({
    ok: z.literal(true),
    runId: RunIdSchema,
    /** The run that does it (combine, send-back, fix, retry), when one starts. */
    followUpRunId: RunIdSchema.optional(),
  }),
});

/** Every runs command; `commands.test.ts` holds each to a route the CLI serves. */
export const runsCommands = [listHeldRunsCommand, approveRunCommand, rejectRunCommand, answerRunCommand, resolveRunCommand] as const;
