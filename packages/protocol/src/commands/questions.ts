/**
 * Questions and comments from agents (#199, master doc › AG-Runtime "MCP tools agents get for working together"):
 * an agent's `ask_designer` puts a question card on the canvas and waits for the answer; its `post_comment` pins a
 * comment to an element ("how critics talk"). Both come to the editor as events; the answer goes back as a command.
 *
 * - Event `question.asked { question }`: a card to show, pinned to `elementId` when the agent named one.
 * - Command `questions.answer { questionId, answer }`: the designer's answer. The agent's `ask_designer` call returns
 *   it. 404 `not-found` when no such question is waiting (answered already, or its agent went away).
 * - Event `question.answered { questionId, answer }`: the card closes, for everyone watching.
 * - Event `comment.created { comment }`: one comment pinned to an element (or a `file:line`).
 *
 * The MCP side is `packages/cli/src/mcp/coordination.ts` (`ScopeCoordinator.ask`, `.answer`, `.comment`). Like
 * `runs.enqueue`, the command joins `COMMANDS` with its route once the daemon owns the coordinator, and the events
 * join `DaemonEventSchema` once the daemon sends them (`commands.test.ts` holds every listed command to a route).
 */

import { z } from "zod";
import { defineCommand } from "./command.js";

/** A stamped source location, `file:line[:col]`, relative to the project root. */
const SrcSchema = z.string().min(1).max(1000);

export const QuestionIdSchema = z.string().min(1).max(200);

/** One question an agent asked, as the card shows it. */
export const AgentQuestionSchema = z.object({
  id: QuestionIdSchema,
  /** The agent that asked: its MCP client name. */
  agent: z.string(),
  /** The asking agent's run (its leaseId), when it holds one. */
  runId: z.string().optional(),
  question: z.string().min(1),
  /** Short answers shown as buttons. The designer may still type their own. */
  options: z.array(z.string()).max(6).optional(),
  /** The element the card is pinned to, `file:line[:col]`. */
  elementId: SrcSchema.optional(),
  /** Epoch ms. */
  at: z.number(),
});
export type AgentQuestion = z.infer<typeof AgentQuestionSchema>;

/** One comment an agent pinned to an element. */
export const AgentCommentSchema = z.object({
  id: z.string().min(1),
  agent: z.string(),
  runId: z.string().optional(),
  /** Where it is pinned: an element, `file:line[:col]`. */
  elementId: SrcSchema,
  body: z.string().min(1),
  at: z.number(),
});
export type AgentComment = z.infer<typeof AgentCommentSchema>;

export const AnswerQuestionRequestSchema = z.object({
  questionId: QuestionIdSchema,
  answer: z.string().refine((s) => s.trim() !== "", "an answer"),
});
export type AnswerQuestionRequest = z.infer<typeof AnswerQuestionRequestSchema>;

export const answerQuestionCommand = defineCommand({
  name: "questions.answer",
  group: "runs",
  method: "POST",
  path: "/api/questions/answer",
  summary: "Answer an agent's question: its ask_designer call returns the answer. 404 not-found when no such question is waiting.",
  request: AnswerQuestionRequestSchema,
  response: z.object({ ok: z.literal(true), questionId: QuestionIdSchema }),
});

export const QuestionAskedEventSchema = z.object({ type: z.literal("question.asked"), question: AgentQuestionSchema });
export const QuestionAnsweredEventSchema = z.object({ type: z.literal("question.answered"), questionId: QuestionIdSchema, answer: z.string() });
export const CommentCreatedEventSchema = z.object({ type: z.literal("comment.created"), comment: AgentCommentSchema });

/** Every event the coordination tools send: `question.*` and `comment.*`. */
export const CoordinationEventSchema = z.discriminatedUnion("type", [QuestionAskedEventSchema, QuestionAnsweredEventSchema, CommentCreatedEventSchema]);
export type CoordinationEvent = z.infer<typeof CoordinationEventSchema>;

export const questionCommands = [answerQuestionCommand] as const;
