/**
 * History credit (#141, master doc › Agentic features › "Credit on every step"): who asked for a step and which agent
 * made it. The same `author { person, agent, model }` the run record carries (docs/architecture.md › Agents), so a
 * step that came from a run and a step written directly read alike in History and in the hand-off PR.
 */

import { z } from "zod";

/**
 * Who made a step. `person`: who asked (the host's git `user.name` until Cloud identities exist). `agent`: the
 * adapter that ran (`claude`, `openai`, `cursor`, `fake`, or an outside agent's MCP client); absent for a direct
 * write, which Inspa made itself. `model`: the model it ran on, when known.
 */
export const StepAuthorSchema = z.object({
  person: z.string().optional(),
  agent: z.string().optional(),
  model: z.string().optional(),
});
export type StepAuthor = z.infer<typeof StepAuthorSchema>;

/**
 * The vote behind a picked option (master doc › "Vote, then land"): the pick got `votes` of the `of` votes cast.
 * Filled by the Cloud vote once it exists; optional everywhere until then.
 */
export const StepVoteSchema = z.object({
  votes: z.number().int().min(0),
  of: z.number().int().min(0),
  /** Where the vote can be read, e.g. the Cloud review page. */
  url: z.string().optional(),
});
export type StepVote = z.infer<typeof StepVoteSchema>;
