/**
 * Inspa overlay protocol: style inspection, previews and reordering. Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/styles.ts) and their types
 * are re-exported here. This file keeps what the overlay runs: the constants and the helpers.
 */

import type * as Protocol from "@inspa/protocol";

export type {
  ClearOrderMessage,
  ComputedStyleMessage,
  DesignTarget,
  DiscardPreviewMessage,
  InspectMessage,
  InspectedProperty,
  MoveSelectionMessage,
  ReorderPreviewMessage,
  StyleChange,
  StylePreviewMessage,
  StylesMessage,
  StylesToOverlayMessage,
  StylesToUiMessage,
} from "@inspa/protocol";

/** CSS properties (kebab-case) the style inspector reads and may preview (#189). */
export const INSPECTED_PROPERTIES = [
  "width",
  "height",
  "padding",
  "margin",
  "gap",
  "display",
  "flex-direction",
  "align-items",
  "justify-content",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "letter-spacing",
  "text-align",
  "color",
  "background-color",
  "border",
  "border-radius",
  "box-shadow",
  "opacity",
  "overflow",
  // Hug / Fill / Fixed sizing (#422): what Fill writes in a flex parent.
  "flex",
  "flex-grow",
  "min-width",
  "min-height",
  "align-self",
  // Grid (#429): the container's template and gaps, and a grid child's span.
  "grid-template-columns",
  "grid-template-rows",
  "column-gap",
  "row-gap",
  "grid-column",
  "grid-row",
] as const satisfies typeof Protocol.INSPECTED_PROPERTIES;
