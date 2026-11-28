/**
 * Inspa overlay protocol: hover, selection, pins and highlighting. Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/selection.ts) and their types
 * are re-exported here. This file keeps what the overlay runs: the constants and the helpers.
 */

export type {
  ClearMessage,
  DeselectMessage,
  GlintMessage,
  HighlightMessage,
  HitMessage,
  HitTestMessage,
  HoverMessage,
  PinAnchor,
  PinMessage,
  SelectMatchingMessage,
  SelectMessage,
  SelectMissingMessage,
  SelectSrcMessage,
  SelectedElement,
  SelectionLostMessage,
  SelectionProofItem,
  SelectionProofMessage,
  SelectionToOverlayMessage,
  SelectionToUiMessage,
} from "@inspa/protocol";

/** At most this many elements can be selected at once (#257). */
export const MAX_SELECTION = 20;
