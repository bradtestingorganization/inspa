/**
 * Inspa overlay protocol: saved review-thread anchors (#941). Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/anchors.ts) and their types
 * are re-exported here. This file keeps what the overlay runs: the constants and the helpers.
 */

export type {
  AnchorsMessage,
  AnchorsResultMessage,
  AnchorsToOverlayMessage,
  AnchorsToUiMessage,
  ThreadAnchor,
} from "@inspa/protocol";

/** At most this many saved-thread pins are drawn (#941). */
export const MAX_THREAD_ANCHORS = 200;
