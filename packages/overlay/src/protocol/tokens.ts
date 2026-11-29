/**
 * Inspa overlay protocol: token usage, token preview and selection colours. Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/tokens.ts) and their types
 * are re-exported here, and the constants the schemas are built from come from the zod-free
 * `@inspa/protocol/overlay/constants` (#51). This file keeps what the overlay runs: its own constants and the helpers.
 */

import { TOKEN_USAGE_PROPERTIES } from "@inspa/protocol/overlay/constants";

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

export { TOKEN_USAGE_PROPERTIES };

/** Most elements outlined / reported by one `inspa:token-usage` (#356). */
export const MAX_TOKEN_USAGE = 200;
