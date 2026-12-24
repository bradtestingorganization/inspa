/**
 * Inspa overlay protocol: the page crashed (FR-8, #442). Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/frame-error.ts) and their
 * types are re-exported here. What the overlay runs is ../features/frame-error.ts.
 */

export type { FrameErrorMessage, FrameErrorToUiMessage, FrameGoneMessage, FrameShownMessage } from "@inspa/protocol";
