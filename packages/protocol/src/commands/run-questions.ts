/**
 * Commands: a run's questions to the designer (#443, master doc › Canvas screens › E11 Runs › RN-6), served by the CLI's
 * run desk (`packages/cli/src/runs-desk.ts`). The answer is `runs.answer` (`./runs.ts`).
 *
 * - `POST /api/runs/ask { text, quickAnswers?, target?, runId? }`: what the MCP tool `ask_designer` sends. The call is
 *   held until the designer answers on the run's card, then answers `{ ok, runId, answer }`. With no `runId`, the run on
 *   `target`'s file, else the only one going. 409 `no-run` when no run is going; 400 `invalid-request` on a body that
 *   does not fit.
 * - `GET /api/runs/questions`: the questions runs wait on now, for a tab that opened after they were asked.
 *
 * Kept apart from `./runs.ts` because the question's shape lives in `../run-events.ts`, which imports `./runs.ts`.
 */

import { z } from "zod";
import { RunQuestionSchema } from "../run-events.js";
import { defineCommand, NoRequestSchema } from "./command.js";
import { RunIdSchema } from "./runs.js";

/**
 * What `ask_designer` sends, as lenient as the tool's own input: the route drops a blank quick answer and keeps the
 * first six (`MAX_QUICK_ANSWERS`), never refusing more; `target` is the element as the agent wrote it.
 */
export const AskRunRequestSchema = z.object({
  /** The question, a sentence or two. */
  text: z
    .string()
    .max(1000)
    .refine((s) => s.trim() !== "", "the question"),
  quickAnswers: z.array(z.string()).optional(),
  /** The element it is about, `file:line[:col]`. */
  target: z.string().optional(),
  /** The run that asks; absent: the run on `target`'s file, else the only one going. */
  runId: RunIdSchema.optional(),
});

export const askRunCommand = defineCommand({
  name: "runs.ask",
  group: "runs",
  method: "POST",
  path: "/api/runs/ask",
  summary: "Ask the designer one question on a going run's card (MCP ask_designer); held until answered. 409 no-run.",
  request: AskRunRequestSchema,
  response: z.object({ ok: z.literal(true), runId: RunIdSchema, answer: z.string() }),
});

/** A question a run waits on, with its run. */
export const OpenRunQuestionSchema = RunQuestionSchema.extend({ runId: RunIdSchema });

export const runQuestionsCommand = defineCommand({
  name: "runs.questions",
  group: "runs",
  method: "GET",
  path: "/api/runs/questions",
  summary: "The questions runs are waiting on now, oldest run first.",
  request: NoRequestSchema,
  response: z.object({ questions: z.array(OpenRunQuestionSchema) }),
});

/** Every run-question command; `commands.test.ts` holds each to a route the CLI serves. */
export const runQuestionsCommands = [askRunCommand, runQuestionsCommand] as const;
