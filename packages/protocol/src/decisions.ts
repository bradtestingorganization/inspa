/**
 * Decision memory (#657, master doc › Canvas screens › E15 › PN-10 Decisions, RN-13 Option criteria; Terms ›
 * Decision): every pick between options, with its losers, criteria, metrics, reasons and votes, gathered from the
 * intent records into one index (`packages/core/src/decisions.ts`). The Decisions panel (⌘6) and the hand-off read
 * it. Plain data; every string is fit for any file (no git words: a loser lives in a "draft" or an "explore draft").
 */

import { z } from "zod";
import { ExploreDraftIdSchema, OptionMetricsSchema } from "./explore.js";

const LetterSchema = z.string().regex(/^[A-Z]$/);

/**
 * Where a losing take lives: a take of a committed draft (`inspa/drafts/<draft>/`), an explore draft, or nowhere: an
 * explore draft the designer threw away (DX-6), whose reasons and metrics the pick still keeps.
 */
export const DecisionPlaceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("draft"), draft: ExploreDraftIdSchema, letter: LetterSchema }),
  z.object({ kind: z.literal("explore-draft"), id: ExploreDraftIdSchema, session: z.string().min(1) }),
  z.object({ kind: z.literal("thrown-away"), id: ExploreDraftIdSchema, session: z.string().min(1) }),
]);
export type DecisionPlace = z.infer<typeof DecisionPlaceSchema>;

/** One vote: the take it went to, who cast it and why (E15 › RN-13 "A vote": the reason is optional). */
export const DecisionVoteSchema = z.object({
  letter: LetterSchema,
  who: z.string().min(1).optional(),
  reason: z.string().min(1).optional(),
});
export type DecisionVote = z.infer<typeof DecisionVoteSchema>;

/** One option of a pick: its letter, what it was, and the metrics the check pass recorded for it. */
export const DecisionOptionSchema = z.object({
  letter: LetterSchema,
  summary: z.string(),
  metrics: OptionMetricsSchema.optional(),
});

/** An option that lost, with the reasons from the vote and where it is kept. */
export const DecisionLoserSchema = DecisionOptionSchema.extend({
  reasons: z.array(z.string()),
  lives: DecisionPlaceSchema,
});
export type DecisionLoser = z.infer<typeof DecisionLoserSchema>;

export const DecisionSchema = z.object({
  /** `draft:<name>` for a draft's pick, `pick:<session>:<name>` for a flow-level pick. */
  id: z.string().min(1),
  kind: z.enum(["draft", "flow"]),
  /** The pick's name: the draft, or the options run (`onboarding`). */
  name: z.string().min(1),
  /** ISO time of the pick (its `picked-at`, else the best the record has). */
  when: z.string().optional(),
  who: z.object({ by: z.string().optional(), person: z.string().optional(), agent: z.string().optional() }),
  /** What the pick was about: the screen (a route, or a screen draft's name) or the component. */
  about: z.object({ screen: z.string().optional(), component: z.string().optional() }),
  /** What was asked. */
  asked: z.string().optional(),
  /** The chosen take (a letter, or `mix` when sections of several were combined) and why. */
  chosen: z.object({
    letter: z.union([LetterSchema, z.literal("mix")]),
    summary: z.string(),
    why: z.string().optional(),
    /** The chosen option's check pass metrics at pick time, when the pick kept them (an explore pick, DX-2). */
    metrics: OptionMetricsSchema.optional(),
  }),
  /** The takes a mix used, when `chosen.letter` is `mix`. */
  mixed: z.array(DecisionOptionSchema).optional(),
  losers: z.array(DecisionLoserSchema),
  criteria: z.array(z.string()),
  votes: z.array(DecisionVoteSchema),
  /**
   * Where to open it: the draft and, when recorded, the History step the pick made (`step`, 0 is the start) in the
   * design (session id) `session`. A draft's pick made with no design open has no step.
   */
  links: z.object({
    draft: ExploreDraftIdSchema.optional(),
    step: z.number().int().nonnegative().optional(),
    session: z.string().min(1).optional(),
  }),
});
export type Decision = z.infer<typeof DecisionSchema>;
