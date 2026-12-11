/**
 * Inspa overlay protocol: style inspection, previews and reordering. Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/styles.ts) and their types
 * are re-exported here, and the constants the schemas are built from come from the zod-free
 * `@inspa/protocol/overlay/constants` (#51). This file keeps what the overlay runs: its own constants and the helpers.
 */

import { INSPECTED_PROPERTIES } from "@inspa/protocol/overlay/constants";

export type {
  ClearOrderMessage,
  ComputedStyleMessage,
  DesignTarget,
  DiscardPreviewMessage,
  InspectMessage,
  InspectedProperty,
  MoveSelectionMessage,
  BoxRef,
  ReorderPreviewMessage,
  ReorderRoomMessage,
  StyleChange,
  StylePreviewMessage,
  StylesMessage,
  StylesToOverlayMessage,
  StylesToUiMessage,
} from "@inspa/protocol";

export { INSPECTED_PROPERTIES };

