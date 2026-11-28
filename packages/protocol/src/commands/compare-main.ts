/**
 * Commands: Compare with main (cli `api.ts` `handleCompare` over core `compare-base.ts`). The app from the repo's base
 * branch (`main`, or `baseBranch` in `inspa.config.json`) runs next to the design session in a detached worktree, so
 * the designer sees the whole change against what shipped.
 *
 * Both commands answer the base app's state ({@link CompareMainStateSchema}). `POST { on: true }` waits until the base
 * app serves; when it can't start, the answer is 502 with `state: "error"` (the same shape, not
 * {@link ErrorReplySchema}). Turned off while starting, it answers `off` with 200. A body without a boolean `on` is 400.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

/** The base app: `off`, `starting`, `ready` (where it serves and what it runs) or `error` (why it couldn't start). */
export const CompareMainStateSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("off") }),
  z.object({ state: z.literal("starting") }),
  z.object({
    state: z.literal("ready"),
    /** The base app's dev server. */
    url: z.string().min(1),
    /** The branch asked for (`main`). */
    ref: z.string().min(1),
    /** What it resolved to (`main` or `origin/main`). */
    resolvedRef: z.string().min(1),
    /** The commit the base worktree is at. */
    commit: z.string().min(1),
  }),
  z.object({ state: z.literal("error"), error: z.string() }),
]);

export const getCompareMainCommand = defineCommand({
  name: "session.compareState",
  group: "session",
  method: "GET",
  path: "/api/compare-main",
  summary: "Whether the base branch's app is running next to the session for Compare, and where.",
  request: NoRequestSchema,
  response: CompareMainStateSchema,
});

export const setCompareMainCommand = defineCommand({
  name: "session.compare",
  group: "session",
  method: "POST",
  path: "/api/compare-main",
  summary:
    "Start (`on: true`, answers once it serves; 502 `state: error` when it can't) or stop (`on: false`) the base branch's app for Compare.",
  request: z.object({ on: z.boolean() }),
  response: CompareMainStateSchema,
});

/** The Compare commands, for `COMMANDS`. */
export const compareMainCommands = [getCompareMainCommand, setCompareMainCommand];
