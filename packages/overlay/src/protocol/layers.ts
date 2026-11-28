/**
 * Inspa overlay protocol: layers tree. Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/layers.ts) and their types
 * are re-exported here. This file keeps what the overlay runs: the constants and the helpers.
 */

export type {
  GetTreeMessage,
  HoverNodeMessage,
  LayerNode,
  LayersToOverlayMessage,
  LayersToUiMessage,
  SelectNodeMessage,
  TreeMessage,
} from "@inspa/protocol";
