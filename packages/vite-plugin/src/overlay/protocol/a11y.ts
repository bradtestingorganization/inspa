/**
 * Inspa overlay protocol: accessibility facts and focus order. Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/a11y.ts) and their types
 * are re-exported here. This file keeps what the overlay runs: the constants and the helpers.
 */

export type {
  A11yFacts,
  A11yMessage,
  A11yToOverlayMessage,
  A11yToUiMessage,
  FocusOrderMessage,
  GetA11yMessage,
} from "@inspa/protocol";
