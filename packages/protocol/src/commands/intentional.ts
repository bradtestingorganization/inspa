/**
 * Commands: Mark as intentional, no agent (cli `intentional-api.ts`). Which off-system values an inline
 * `inspa-ignore-*` comment or the team rules in `inspa.config.json` mark as intentional at each element, and the write
 * that adds `inspa-ignore-next-line <kind>` above one element, as one session step (one Undo).
 *
 * Refusals are {@link ErrorReplySchema}: 400 `invalid-request`, 403 `out-of-scope` (a file outside the designer's
 * scope), 409 `busy`, 422 with the edit's own `reason`. Both are POST only.
 *
 * Deliberately stricter than the routes (as in `shapes.ts`): the list refuses more than 5,000 `srcs` or `values`
 * (core `MAX_INTENTIONAL_SRCS`, `MAX_INTENTIONAL_VALUES`) and entries that aren't strings under 1,024 characters,
 * where the route drops them; `route` must be a same-origin path here, where the route drops a bad one.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { defineCommand } from "./command.js";
import { DesignFindingSchema, DirectEditReplyShape, PageRouteSchema, SourceLocationSchema } from "./shapes.js";

/** The kinds of off-system value the design check finds and a comment can mark (core `CHECK_KINDS`). */
const CheckKindSchema = DesignFindingSchema.shape.kind;

/** How much a kind counts in the team rules (core `RuleLevel`). */
const RuleLevelSchema = z.enum(["off", "warn", "error"]);

/** A string the list reads: the route drops longer ones. */
const ShortSchema = z.string().max(1023);

/** At most this many `srcs`, and this many `values` (core `MAX_INTENTIONAL_SRCS`, `MAX_INTENTIONAL_VALUES`). */
const MAX_INTENTIONAL = 5000;

export const intentionalListCommand = defineCommand({
  name: "edit.intentional",
  group: "edit",
  method: "POST",
  path: "/api/intentional/list",
  summary:
    "For each element, the kinds an inline `inspa-ignore-*` comment or the team rules mark as intentional there (elements with nothing marked are left out). Reads files only.",
  request: z.object({
    /** The elements, `file:line:col`. */
    srcs: z.array(ShortSchema).max(MAX_INTENTIONAL),
    /** What the page check found: each value the rules' `allow` list covers is answered as `<kind>=<value>`. */
    values: z
      .array(z.object({ src: ShortSchema, kind: ShortSchema, value: ShortSchema }))
      .max(MAX_INTENTIONAL)
      .optional(),
  }),
  response: z.object({
    /** By element: the kinds marked (`spacing`), `*` for every kind, and `<kind>=<value>` for an allowed value. */
    intentional: z.record(z.string(), z.array(z.string())),
    /** There when a config file with a `check` key applies. */
    rules: z
      .object({
        /** Relative to the project root: `inspa.config.json`, `../../inspa.config.json`. */
        file: z.string(),
        /** Every kind's level. */
        levels: z.record(CheckKindSchema, RuleLevelSchema),
        /** The file is broken; `levels` are then the defaults. */
        error: z.string().optional(),
      })
      .optional(),
  }),
});

export const markIntentionalCommand = defineCommand({
  name: "edit.markIntentional",
  group: "edit",
  method: "POST",
  path: "/api/intentional",
  summary:
    "Mark as intentional: write `inspa-ignore-next-line <kind>` above the element (or add the kind to the comment already there), as one `inspector` step. 422 `unchanged`, `cant-place`, `dependency`, `not-found`, `invalid`.",
  request: z.object({
    target: SourceLocationSchema,
    kind: CheckKindSchema,
    route: PageRouteSchema.optional(),
  }),
  response: z.object({
    // `src` is the element after the edit: a new comment line moves it down one.
    ...DirectEditReplyShape,
    /** The tag as written: `h1`, `Button`. */
    tag: z.string(),
    kind: CheckKindSchema,
    /** A new comment line, or the kind added to the comment already above the element. */
    how: z.enum(["comment", "kind"]),
  }),
});

export const intentionalCommands = [intentionalListCommand, markIntentionalCommand] as const;
