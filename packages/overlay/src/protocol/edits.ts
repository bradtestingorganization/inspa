/**
 * Inspa overlay protocol: edit marks and inline text editing. Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/edits.ts) and their types
 * are re-exported here. This file keeps what the overlay runs: the constants and the helpers.
 */

export type {
  EditDetailsMessage,
  EditMark,
  EditedElement,
  EditsMessage,
  EditsToOverlayMessage,
  EditsToUiMessage,
  MarkEditsMessage,
  TextAskMessage,
  TextBeginMessage,
  TextCancelMessage,
  TextCommitMessage,
  TextRequestMessage,
  TextRevertMessage,
} from "@inspa/protocol";
