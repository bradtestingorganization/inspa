/**
 * Inspa overlay protocol: token usage, token preview and selection colours. Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/tokens.ts) and their types
 * are re-exported here. This file keeps what the overlay runs: the constants and the helpers.
 */

import type * as Protocol from "@inspa/protocol";

export type {
  SelectionColour,
  SelectionColourRule,
  SelectionColoursMessage,
  SelectionColoursResultMessage,
  TokenPreviewMessage,
  TokenUsageMessage,
  TokenUsageProperty,
  TokenUsageResultMessage,
  TokensToOverlayMessage,
  TokensToUiMessage,
} from "@inspa/protocol";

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
] as const satisfies typeof Protocol.TOKEN_USAGE_PROPERTIES;

/** Most elements outlined / reported by one `inspa:token-usage` (#356). */
export const MAX_TOKEN_USAGE = 200;
