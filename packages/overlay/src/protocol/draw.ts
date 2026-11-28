/**
 * Inspa overlay protocol: Draw on the page (#734). Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/draw.ts) and their types
 * are re-exported here. This file keeps what the overlay runs: the constants and the helpers.
 */

export type {
  BoxesMessage,
  DrawToOverlayMessage,
  DrawToUiMessage,
  GetBoxesMessage,
  MarkBox,
} from "@inspa/protocol";
