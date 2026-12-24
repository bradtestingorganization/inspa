/**
 * Commands: the design system's health and its one-click fixes, no agent (cli `system-api.ts` over core
 * `system-audit.ts` and `edit/system-fix.ts`).
 *
 * - `GET /api/system/audit` reads the project once: how often each token `GET /api/tokens` lists is used and where,
 *   the hand-written values that could be tokens, and each file's stylesheet imports.
 * - `POST /api/system/fix` is a fix: `snap` hand-written values to their token, `merge` one token into another,
 *   `remove` an unused token, or `make-token` from a repeated value. With `dryRun: true` it answers the plan (every
 *   line that would change) and writes nothing; otherwise it writes the plan as one `tokens` session step (one Undo).
 *
 * Refusals are {@link ErrorReplySchema} with `ok: false` and a `reason`: 400 `invalid`, 422 `not-found`, `in-use`,
 * `unsupported`, `too-many` or `nothing` (core `SystemFixReason`), 409 `busy` while another edit runs, 413 on a body
 * too large.
 *
 * Stricter than the route on purpose: core trims each name, file and value first; here they are described trimmed.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";
import { PageRouteSchema } from "./shapes.js";

/** A token a fix names (core `TOKEN`): `--space-3`. */
const FixTokenSchema = z.string().regex(/^--[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/);

/** A new token's name (core `tokens-write.ts` `NAME`). */
const NewTokenNameSchema = z.string().regex(/^--[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/);

/** Core `MAX_ITEMS`: most lines one fix names. */
const MAX_FIX_ITEMS = 1000;

/** A hand-written value on one line (core `FixSite`), as the audit found it. */
const FixSiteShape = {
  file: z.string().trim().min(1),
  line: z.number().int().positive(),
  /** As written there: `13px`. */
  value: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[^\n;{}]*$/),
};

/** A fix (core `SystemFix`). */
export const SystemFixSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("snap"),
    items: z
      .array(z.object({ ...FixSiteShape, token: FixTokenSchema }))
      .min(1)
      .max(MAX_FIX_ITEMS),
  }),
  z.object({ kind: z.literal("merge"), from: FixTokenSchema, into: FixTokenSchema }).refine((f) => f.from !== f.into, "a token can't be merged into itself"),
  z.object({ kind: z.literal("remove"), name: FixTokenSchema }),
  z
    .object({
      kind: z.literal("make-token"),
      name: NewTokenNameSchema,
      /** No `;`, `{`, `}`, line breaks or comments, at most 200 characters, never `var()` of itself. */
      value: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .regex(/^(?![\s\S]*(?:[;{}\n\r]|\/\*|\*\/))/),
      /** The Inspector field kind it came from (`spacing`). */
      tokenKind: z
        .string()
        .regex(/^[a-z-]{1,32}$/)
        .optional(),
      items: z.array(z.object(FixSiteShape)).min(1).max(MAX_FIX_ITEMS),
    })
    .refine((f) => !new RegExp(`var\\(\\s*${f.name}\\s*[,)]`).test(f.value), "a token can't refer to itself"),
]);

/** What a fix changes (core `SystemFixPlan`): the preview the System tab shows. */
const SystemFixPlanShape = {
  kind: z.enum(["snap", "merge", "remove", "make-token"]),
  changes: z.array(
    z.object({
      file: z.string(),
      /** 0 for a line added at the end of the tokens file's block. */
      line: z.number().int().min(0),
      before: z.string(),
      /** Null: the line is deleted. */
      after: z.string().nullable(),
    }),
  ),
  files: z.array(z.string()),
  /** Lines given that no longer hold their value (the file changed since the audit). */
  stale: z.number().int().min(0),
  /** One line for History and the toast. */
  summary: z.string(),
};

/** A hand-written value the audit found (core `RawValue`). */
const RawValueSchema = z.object({
  kind: z.enum(["color", "spacing", "radius", "font-size"]),
  /** As written: `#1F2937`, `13px`. */
  value: z.string(),
  /** The CSS property it is set on (`padding`). */
  prop: z.string(),
  file: z.string(),
  line: z.number().int().positive(),
});

export const systemAuditCommand = defineCommand({
  name: "tokens.audit",
  group: "tokens",
  method: "GET",
  path: "/api/system/audit",
  summary:
    "The design system's health in one read of the project: each token's uses and files, the hand-written values that could be tokens, and each file's stylesheet imports.",
  request: NoRequestSchema,
  response: z.object({
    /** Token → how often it is used and in which files. */
    uses: z.record(z.string(), z.object({ n: z.number().int().min(0), files: z.array(z.string()) })),
    raw: z.array(RawValueSchema),
    /** More hand-written values were found than `raw` holds. */
    rawTruncated: z.boolean(),
    /** File → the stylesheets it imports. */
    imports: z.record(z.string(), z.array(z.string())),
    /** Source files read. */
    files: z.number().int().min(0),
  }),
});

export const systemFixCommand = defineCommand({
  name: "tokens.fix",
  group: "tokens",
  method: "POST",
  path: "/api/system/fix",
  summary:
    "A one-click design-system fix (snap, merge, remove, make-token). `dryRun: true` answers the plan and writes nothing; otherwise it is written as one session step. 409 `busy` while an edit runs.",
  request: z.intersection(SystemFixSchema, z.object({ dryRun: z.boolean().optional(), route: PageRouteSchema.optional() })),
  response: z
    .object({
      ...SystemFixPlanShape,
      /** Only once written: `ok`, the History line as `message`, and the session step it became. */
      ok: z.literal(true).optional(),
      message: z.string().optional(),
      step: z.number().int().min(0).optional(),
    })
    .refine((r) => (r.ok === true) === (r.message !== undefined), "a written fix answers ok and message, a dry run neither")
    .refine((r) => r.step === undefined || r.ok === true, "only a written fix is a step"),
});

/** The design-system health commands, for `COMMANDS`. */
export const systemCommands = [systemAuditCommand, systemFixCommand];
