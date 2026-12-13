/**
 * Commands: design tokens and breakpoints. Reads from cli `routes/tokens.ts`; writes from `edit-routes/tokens.ts`,
 * `token-new-api.ts` and `token-rename-api.ts`. Every write is one `tokens` session step (one Undo) and refuses
 * with {@link ErrorReplySchema} (`reason`: `invalid`, `exists`, `no-tokens-file`, `not-found`, `busy`, …).
 */

import { z } from "zod";
import { TokenUsageCountsSchema, TokenUsageSchema } from "../token-usage.js";
import { defineCommand, NoRequestSchema } from "./command.js";

/**
 * One design token as `GET /api/tokens` lists it (core `DesignToken`). `file: "tailwind"` marks the Tailwind theme scale.
 * Not `Token`: `@inspa/ui` re-exports these types next to its own `Token` (#60).
 */
export const DesignTokenSchema = z.object({
  name: z.string(),
  value: z.string(),
  file: z.string(),
  /** The value per theme id (`dark`, …) when a theme overrides it. */
  themes: z.record(z.string(), z.string()).optional(),
});
export type DesignToken = z.infer<typeof DesignTokenSchema>;

export const listTokensCommand = defineCommand({
  name: "tokens.list",
  group: "tokens",
  method: "GET",
  path: "/api/tokens",
  summary: "The project's design tokens, found as the agent's context finds them, plus the Tailwind theme scale.",
  request: NoRequestSchema,
  response: z.object({ files: z.array(z.string()), tokens: z.array(DesignTokenSchema) }),
});

/** One source line that uses or declares a token (core `TokenRef`). */
export const TokenRefSchema = z.object({
  file: z.string(),
  line: z.number(),
  /** The line, trimmed (at most 160 characters). */
  text: z.string(),
  /** The line declares the token rather than using it. */
  definition: z.boolean().optional(),
});
export type TokenRef = z.infer<typeof TokenRefSchema>;

export const tokenUsageCommand = defineCommand({
  name: "tokens.usage",
  group: "tokens",
  method: "GET",
  path: "/api/tokens/usage",
  summary:
    "Where each token is used (TK-3, #1608): `token` gives its uses with component and routes, no query gives counts per token (unused ones 0); `name` gives the source lines that reference it (#356).",
  request: z.object({
    name: z.string().min(1).optional(),
    token: z
      .string()
      .regex(/^--[A-Za-z0-9_-]{1,128}$/)
      .optional(),
  }),
  response: z.union([TokenUsageSchema, TokenUsageCountsSchema, z.object({ name: z.string(), refs: z.array(TokenRefSchema), truncated: z.boolean() })]),
});

/** Where one mode (`base` or a theme id) of a token is declared (core `TokenModeSource`). */
export const TokenModeSourceSchema = z.object({ mode: z.string(), value: z.string(), file: z.string(), line: z.number() });
export type TokenModeSource = z.infer<typeof TokenModeSourceSchema>;

export const tokenModesCommand = defineCommand({
  name: "tokens.modes",
  group: "tokens",
  method: "GET",
  path: "/api/tokens/modes",
  summary: "Where each mode of a token is declared: what `tokens.setValue` with a `mode` changes.",
  request: z.object({ name: z.string().regex(/^--[A-Za-z0-9_-]{1,64}$/) }),
  response: z.object({ name: z.string(), modes: z.array(TokenModeSourceSchema) }),
});

/** The format of a token's source file (core `TokenFormat`). */
export const TokenFormatSchema = z.enum(["tailwind", "css", "json"]);
export type TokenFormat = z.infer<typeof TokenFormatSchema>;

/** One place a token's value is written (core `TokenDefinition`). `mode` is `base` or a theme id. */
export const TokenModelDefinitionSchema = z.object({
  file: z.string(),
  line: z.number(),
  mode: z.string(),
  value: z.string(),
  format: TokenFormatSchema,
  /** TK-4 (#1693): this file is generated from that tokens source; edits go there ("Edits go to <file>"). */
  generatedFrom: z.string().optional(),
  /** Whether an edit can be written; `{ reason }` when not (a generated file with no source found). */
  editable: z.union([z.literal(true), z.object({ reason: z.string() })]),
});
export type TokenModelDefinition = z.infer<typeof TokenModelDefinitionSchema>;

/** One line that uses a token, not a definition (core `TokenUsage`). */
export const TokenModelUsageSchema = z.object({ file: z.string(), line: z.number(), text: z.string() });
export type TokenModelUsage = z.infer<typeof TokenModelUsageSchema>;

/** One token wherever it lives (core `TokenModelEntry`): values, alias chains and resolved values per mode. */
export const TokenModelEntrySchema = z.object({
  name: z.string(),
  format: TokenFormatSchema,
  /** The file that holds its base value, root-relative. */
  file: z.string(),
  /** The value as written, per mode: `base` first, then theme ids. */
  values: z.record(z.string(), z.string()),
  /** Per mode, the tokens its value points through, nearest first. Empty: a literal. */
  aliases: z.record(z.string(), z.array(z.string())),
  /** Per mode, the value at the end of the alias chain. */
  resolved: z.record(z.string(), z.string()),
  definitions: z.array(TokenModelDefinitionSchema),
  /** Only with `usages=1`. */
  usages: z.array(TokenModelUsageSchema).optional(),
});
export type TokenModelEntry = z.infer<typeof TokenModelEntrySchema>;

export const tokenModelCommand = defineCommand({
  name: "tokens.model",
  group: "tokens",
  method: "GET",
  path: "/api/tokens/model",
  summary: "One entry per token wherever it lives (Tailwind v4 `@theme`, CSS custom properties, token JSON); `usages=1` adds where each is used.",
  request: z.object({ usages: z.literal("1").optional() }),
  response: z.object({ tokens: z.array(TokenModelEntrySchema) }),
});

/** A breakpoint width found in the project's CSS (core `CssBreakpoint`). */
export const CssBreakpointSchema = z.object({
  /** In CSS px (`em`/`rem` × 16). */
  width: z.number(),
  query: z.enum(["max-width", "min-width", "token"]),
  file: z.string(),
});
export type CssBreakpoint = z.infer<typeof CssBreakpointSchema>;

export const breakpointsCommand = defineCommand({
  name: "tokens.breakpoints",
  group: "tokens",
  method: "GET",
  path: "/api/breakpoints",
  summary: "The project's breakpoint widths and, with `src`, the stylesheet rule that styles that element (409 `stale-source` when the line moved).",
  /** `src` is a location that may carry its selection token (`file:line:col#<rev>.<mark>`). */
  request: z.object({ src: z.string().optional() }),
  response: z.object({
    breakpoints: z.array(CssBreakpointSchema),
    rule: z.object({ selector: z.string(), file: z.string() }).nullable(),
  }),
});

/** A new token: the custom property, its value and the Inspector field kind it came from. */
export const NewTokenSchema = z.object({
  name: z.string(),
  value: z.string(),
  kind: z
    .string()
    .regex(/^[a-z-]{1,32}$/)
    .optional(),
});
export type NewToken = z.infer<typeof NewTokenSchema>;

export const checkNewTokenCommand = defineCommand({
  name: "tokens.checkNew",
  group: "tokens",
  method: "GET",
  path: "/api/make-token",
  summary: "Dry run of Make token: the CSS tokens file a new token would go in, or why it can't. Writes nothing.",
  request: z.object({ name: z.string().optional(), value: z.string().optional(), kind: z.string().optional() }),
  response: z.object({ ok: z.literal(true), tokensFile: z.string() }),
});

/** What every token write answers besides its own fields. `step` is the recorded session step. */
const TokenWriteReplyShape = {
  ok: z.literal(true),
  message: z.string(),
  step: z.unknown().optional(),
};

export const newTokenCommand = defineCommand({
  name: "tokens.create",
  group: "tokens",
  method: "POST",
  path: "/api/tokens/new",
  summary: "Add one custom property to the project's CSS tokens file, after the last token of its group.",
  request: NewTokenSchema.extend({ route: z.string().optional() }),
  response: z.object({ ...TokenWriteReplyShape, name: z.string(), value: z.string(), kind: z.string().optional(), tokensFile: z.string() }),
});

export const setTokenValueCommand = defineCommand({
  name: "tokens.setValue",
  group: "tokens",
  method: "POST",
  path: "/api/tokens/value",
  summary:
    "Replace one token's value in its tokens file; with `mode`, only that mode's declaration. A token in a generated file is written to its JSON source and spliced into the built file (one step); with no source it is refused (`generated`).",
  request: z.object({
    name: z.string(),
    value: z.string(),
    /** `base`, a theme id or `all`. Absent: the first `:root` declaration. */
    mode: z.string().optional(),
    route: z.string().optional(),
  }),
  response: z.object({
    ...TokenWriteReplyShape,
    name: z.string(),
    value: z.string(),
    previous: z.string(),
    tokensFile: z.string(),
    mode: z.string().optional(),
    files: z.array(z.string()).optional(),
    /** TK-4 (#1693): the edit went to the source (`tokensFile`) and these built files were spliced to match. */
    generated: z.array(z.string()).optional(),
    /** TK-4: a one-time notice, e.g. "Saved to tokens/tokens.json. src/tokens.css is generated; run your token build to regenerate it." */
    notice: z.string().optional(),
  }),
});

/** One line a rename changes (core `TokenRenameChange`). */
export const TokenRenameChangeSchema = z.object({ file: z.string(), line: z.number(), before: z.string(), after: z.string() });
export type TokenRenameChange = z.infer<typeof TokenRenameChangeSchema>;

export const previewTokenRenameCommand = defineCommand({
  name: "tokens.previewRename",
  group: "tokens",
  method: "GET",
  path: "/api/tokens/rename",
  summary: "Every file and line a token rename would change. Writes nothing.",
  request: z.object({ from: z.string(), to: z.string() }),
  response: z.object({
    from: z.string(),
    to: z.string(),
    changes: z.array(TokenRenameChangeSchema),
    files: z.array(z.string()),
    /** More lines would change than `changes` holds: the rename is refused. */
    truncated: z.boolean(),
  }),
});

export const renameTokenCommand = defineCommand({
  name: "tokens.rename",
  group: "tokens",
  method: "POST",
  path: "/api/tokens/rename",
  summary: "Rename a token: its definition and every reference across the repo.",
  request: z.object({ from: z.string(), to: z.string(), route: z.string().optional() }),
  response: z.object({
    ...TokenWriteReplyShape,
    from: z.string(),
    to: z.string(),
    changes: z.array(TokenRenameChangeSchema),
    files: z.array(z.string()),
    count: z.number(),
  }),
});

export const tokensCommands = [
  listTokensCommand,
  tokenUsageCommand,
  tokenModesCommand,
  tokenModelCommand,
  breakpointsCommand,
  checkNewTokenCommand,
  newTokenCommand,
  setTokenValueCommand,
  previewTokenRenameCommand,
  renameTokenCommand,
] as const;
