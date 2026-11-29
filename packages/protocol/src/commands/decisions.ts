/**
 * Commands: decision memory (cli `decisions-api.ts` over core `decisions.ts`, #657; master doc › E15 › PN-10). Every
 * pick between options, with its losers, criteria, votes and reasons, searchable and filtered by screen or component.
 * Read only: building the index writes nothing (`git status` stays as it was).
 *
 * Refusals are {@link ErrorReplySchema} with `ok: false`: 405 for another method, 500 `decisions-failed`.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { DecisionSchema } from "../decisions.js";
import { defineCommand } from "./command.js";

export const listDecisionsCommand = defineCommand({
  name: "canvas.decisions",
  group: "canvas",
  method: "GET",
  path: "/api/decisions",
  summary: "Every pick with its losers, criteria, votes and reasons, newest first; ?q= searches the words, ?screen= and ?component= narrow it.",
  request: z.object({
    q: z.string().max(500).optional(),
    screen: z.string().max(500).optional(),
    component: z.string().max(500).optional(),
  }),
  response: z.object({ decisions: z.array(DecisionSchema) }),
});

/** The decision memory commands, for `COMMANDS`. */
export const decisionsCommands = [listDecisionsCommand];
