/**
 * Commands: the explore project (#448, master doc › PF-Explore, P0-12), served by cli `proposals-api.ts` over core
 * `exploreDesignSystem` (prototypes.ts). An explore project starts from the design system before any route exists:
 * the repo's components and tokens when it has a component library, else the inspa starter kit.
 *
 * Read-only: it writes nothing to the working tree, the index or any ref, and makes no session step. A failed read
 * is {@link ErrorReplySchema} with `ok: false` and `reason: "explore-failed"`; another method answers 405
 * `{ ok: false, error: "Use GET" }`.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

/** A shared component of the repo (core `DesignSystemComponent`). */
export const ExploreComponentSchema = z.object({
  name: z.string().min(1),
  /** Root-relative, POSIX. */
  file: z.string().min(1),
  /** Where the component is declared (1-based). */
  line: z.number().int().positive(),
});

/** A design token of the repo (core `discoverTokens`, name, value and file only). */
export const ExploreTokenSchema = z.object({
  name: z.string().min(1),
  value: z.string(),
  /** Root-relative, POSIX. */
  file: z.string().min(1),
});

const ExploreListsShape = {
  components: z.array(ExploreComponentSchema),
  tokens: z.array(ExploreTokenSchema),
};

/**
 * What an explore project starts from (core `ExploreDesignSystem`). `repo`: the repo has at least one shared
 * component, and `components` and `tokens` are its own. `starter`: it has none, so the project uses the launcher's
 * starter kit `starterKit` (`"kit"`), and `tokens` still lists any tokens the repo has.
 */
export const ExploreDesignSystemSchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("repo"), ...ExploreListsShape }),
  z.object({ source: z.literal("starter"), starterKit: z.literal("kit"), ...ExploreListsShape }),
]);

export const exploreDesignSystemCommand = defineCommand({
  name: "project.explore",
  group: "project",
  method: "GET",
  path: "/api/explore",
  summary:
    "The design system an explore project starts from: the repo's components and tokens, or the inspa starter kit when the repo has no components. Needs no routes in the app; reads only.",
  request: NoRequestSchema,
  response: z.object({ designSystem: ExploreDesignSystemSchema }),
});

/** The explore commands, for `COMMANDS`. */
export const exploreCommands = [exploreDesignSystemCommand];
