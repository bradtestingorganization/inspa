/** Overlay protocol: token usage, token preview and selection colours. */

import { z } from "zod";
import { VersionSchema } from "./version.js";

/**
 * Tokens tab "Where used" (#356): CSS properties the overlay may compare against a
 * token's resolved value. The UI picks the ones that fit the token's kind.
 */
export const TOKEN_USAGE_PROPERTIES = [
  "color",
  "background-color",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "outline-color",
  "fill",
  "stroke",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "row-gap",
  "column-gap",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
  "font-size",
  "font-family",
  "font-weight",
  "line-height",
  "letter-spacing",
  "box-shadow",
] as const;
export const TokenUsagePropertySchema = z.enum(TOKEN_USAGE_PROPERTIES);
export type TokenUsageProperty = z.infer<typeof TokenUsagePropertySchema>;

/**
 * UI → app (#356): outline every element on the page whose computed style resolves to
 * the token `name` (`var(name)`, or `value` when the page doesn't define it) in any of
 * `properties`. `select: true` also turns the matches into one multi-selection (the
 * same `inspa:select` path as Find instances). `name: null` removes the outlines.
 * The overlay answers `inspa:token-usage-result`.
 */
export const TokenUsageMessageSchema = z.object({
  type: z.literal("inspa:token-usage"),
  version: VersionSchema,
  name: z.string().nullable(),
  value: z.string().optional(),
  properties: z.array(z.string()).optional(),
  select: z.boolean().optional(),
});
export type TokenUsageMessage = z.infer<typeof TokenUsageMessageSchema>;

/** App → UI (#356): how many elements on this page use the token, and where they come from. */
export const TokenUsageResultMessageSchema = z.object({
  type: z.literal("inspa:token-usage-result"),
  version: VersionSchema,
  name: z.string(),
  count: z.number(),
  /** `data-inspa-src` of the matches, document order (at most `MAX_TOKEN_USAGE`). */
  srcs: z.array(z.string()),
  /** The CSS properties that matched, across all elements. */
  properties: z.array(z.string()),
});
export type TokenUsageResultMessage = z.infer<typeof TokenUsageResultMessageSchema>;

/**
 * UI → app (#423): preview a token value live by setting the custom property `name` on the
 * page's `:root` (inline style), no file write. `value: null` restores what `:root` had.
 */
export const TokenPreviewMessageSchema = z.object({
  type: z.literal("inspa:token-preview"),
  version: VersionSchema,
  name: z.string(),
  value: z.string().nullable(),
});
export type TokenPreviewMessage = z.infer<typeof TokenPreviewMessageSchema>;

/** One style rule colouring the selection (#515): its file (root-relative), selector, and reach. */
export const SelectionColourRuleSchema = z.object({
  file: z.string(),
  /** The selector as the browser serialises it. */
  selector: z.string(),
  /** Elements inside the selection (the element and its descendants) it styles. */
  inside: z.number(),
  /** Elements outside the selection it also styles. */
  outside: z.number(),
});
export type SelectionColourRule = z.infer<typeof SelectionColourRuleSchema>;

/** One colour used inside the selection (#515). */
export const SelectionColourSchema = z.object({
  /** A token (`--color-ink-muted`) or a raw literal as the browser serialises it (`rgb(91, 96, 112)`). */
  colour: z.string(),
  kind: z.enum(["token", "raw"]),
  /** What it renders as now (for the swatch). */
  value: z.string(),
  /** Elements inside the selection whose rules use it. */
  count: z.number(),
  rules: z.array(SelectionColourRuleSchema),
});
export type SelectionColour = z.infer<typeof SelectionColourSchema>;

/**
 * UI → app (#515): `scan: true` asks for the colours of the selected element's subtree
 * (answered with `inspa:selection-colours-result`); `preview: { from, to }` previews
 * `from` → `var(to)` inside the selection only (no file write); `preview: null` drops it.
 */
export const SelectionColoursMessageSchema = z.object({
  type: z.literal("inspa:selection-colours"),
  version: VersionSchema,
  scan: z.boolean().optional(),
  preview: z.object({ from: z.string(), to: z.string() }).nullable().optional(),
});
export type SelectionColoursMessage = z.infer<typeof SelectionColoursMessageSchema>;

/** App → UI (#515): the colours used inside the selection (`src` = the selected element's stamp, none when nothing is selected). */
export const SelectionColoursResultMessageSchema = z.object({
  type: z.literal("inspa:selection-colours-result"),
  version: VersionSchema,
  src: z.string().optional(),
  colours: z.array(SelectionColourSchema),
});
export type SelectionColoursResultMessage = z.infer<typeof SelectionColoursResultMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export const TokensToUiMessageSchema = z.discriminatedUnion("type", [TokenUsageResultMessageSchema, SelectionColoursResultMessageSchema]);
export type TokensToUiMessage = z.infer<typeof TokensToUiMessageSchema>;
export const TokensToOverlayMessageSchema = z.discriminatedUnion("type", [
  TokenUsageMessageSchema,
  TokenPreviewMessageSchema,
  SelectionColoursMessageSchema,
]);
export type TokensToOverlayMessage = z.infer<typeof TokensToOverlayMessageSchema>;
