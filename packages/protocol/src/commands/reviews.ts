/**
 * Commands: what reviewers wrote on the open design's pull request (cli `reviews-api.ts`). Read from GitHub and never
 * written there. A comment is other people's text: hidden parts are taken out before it is sent, so the text shown is
 * the whole text the agent is given (`review` on `POST /api/edit`).
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

export const MAX_REVIEW_TEXT = 4000;
export const MAX_REVIEW_REMARKS = 20;

/** One person's words in a comment and its replies. */
export const ReviewRemarkSchema = z.object({ author: z.string().max(100), text: z.string().max(MAX_REVIEW_TEXT) });

/** The comment a message asks to fix. */
export const ReviewAskSchema = z.object({
  id: z.string().min(1).max(200),
  /** The file it was written on, relative to the app, and the line in it. */
  file: z.string().max(500).optional(),
  line: z.number().int().positive().optional(),
  said: z.array(ReviewRemarkSchema).min(1).max(MAX_REVIEW_REMARKS),
});
export type ReviewAsk = z.infer<typeof ReviewAskSchema>;

export const ReviewCommentSchema = ReviewAskSchema.extend({
  /** Its page on GitHub. */
  url: z.string(),
  /** When its newest remark was written. */
  at: z.string(),
  /** Everyone in it works on the project. A fix of anyone else's waits to be looked at before it is sent. */
  team: z.boolean(),
  /** The one page the file is for. */
  page: z.string().optional(),
  /** The step that fixed it: `changed` in the design, `sent` in the pull request too. */
  fix: z.enum(["changed", "sent"]).optional(),
});
export type ReviewComment = z.infer<typeof ReviewCommentSchema>;

export const ReviewsSchema = z.object({
  /** The open design's pull request, while it is open. */
  pr: z.object({ number: z.number().int(), url: z.string() }).nullable(),
  /** The comments nobody resolved, newest first. */
  comments: z.array(ReviewCommentSchema),
  /** Changes in the design that the pull request doesn't have and that fix no comment. */
  others: z.number().int(),
  /** Why the comments couldn't be read. */
  error: z.string().optional(),
});
export type Reviews = z.infer<typeof ReviewsSchema>;

export const reviewsCommand = defineCommand({
  name: "handoff.reviews",
  group: "handoff",
  method: "GET",
  path: "/api/session/reviews",
  summary: "What reviewers wrote on the open design's pull request, and which of it is fixed.",
  request: NoRequestSchema,
  response: ReviewsSchema,
});
