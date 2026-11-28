/** Inspa overlay protocol: style inspection, previews and reordering. Re-exported by `../protocol.ts`; see its header for the rules. */

import type { A11yFacts } from "./a11y.js";
import { PROTOCOL_VERSION, type InspaStyles } from "./core.js";
import type { AriaState, ForcedState, StateRule } from "./states.js";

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
] as const;
export type InspectedProperty = (typeof INSPECTED_PROPERTIES)[number];

/** App → UI (#189): computed values of `INSPECTED_PROPERTIES` for the selected element. */
export interface ComputedStyleMessage {
  type: "inspa:computed-style";
  version: typeof PROTOCOL_VERSION;
  src: string;
  /** The element's call site (`data-inspa-usage`), if stamped: tells instances of one component apart (#257). */
  usage?: string;
  style: Record<string, string>;
  /** The state forced on the element when these values were read (#265); absent for the resting state. */
  state?: ForcedState;
  /** The stylesheet rules that style the forced `state` on this element, in cascade order (#265). */
  rules?: StateRule[];
  /**
   * State-scoped edits (#453), with `state`: the element's own resting class rule a new state
   * rule goes beside (`.btn--secondary` in `src/components/Button.css`), or null when no
   * stylesheet class rule styles it (inline styles only: its state can't be scoped).
   */
  base?: StateRule | null;
  /** The selected element only (#368): the ARIA/form states it can take and its styles use. */
  states?: AriaState[];
}

/** One CSS change from a design-mode drag (#190) or the style inspector (#189). */
export interface StyleChange {
  /** CSS property, kebab-case: `padding-left`, `padding` (all sides), `width`. */
  prop: string;
  /** CSS value: `var(--space-4)`, `0`, `180px`. */
  value: string;
  /** The spacing token the value snapped to, e.g. `--space-4`. */
  token?: string;
  /** True when the value is not on the design system's scale (Shift-drag). */
  offSystem?: boolean;
  /** Only in this interaction state (#265): the `:hover` rule, not the resting style. */
  state?: ForcedState;
}

/** Who a design-mode message is about: the element's stamp. */
export interface DesignTarget {
  /** `data-inspa-src` of the element. */
  src: string;
  /** `data-inspa-usage` (call site of a composite), if any. */
  usage?: string;
  component: string;
  tag: string;
}

/**
 * App → UI, design mode: a drag ended and the overlay is previewing these
 * changes on the element. Later changes to the same `prop` replace earlier ones.
 * UI → app (#189), same shape: preview the style inspector's pending changes
 * for this element (replacing its previous inspector preview; `[]` drops it).
 */
export interface StylePreviewMessage extends DesignTarget {
  type: "inspa:style-preview";
  version: typeof PROTOCOL_VERSION;
  changes: StyleChange[];
}

/**
 * App → UI, design mode: the element was dragged to a new place among its
 * siblings. `beforeSrc` (or `afterSrc` when dropped last) is the call site
 * (`usage` if it has one, else `src`) of the sibling it now sits next to.
 */
export interface ReorderPreviewMessage extends DesignTarget {
  type: "inspa:reorder-preview";
  version: typeof PROTOCOL_VERSION;
  beforeSrc?: string;
  afterSrc?: string;
  /** Component name of that sibling. */
  siblingComponent: string;
  /**
   * #1754: the selection tokens of the element's and the sibling's places, by location, as the page
   * could prove them when the move was made (see `InspaElementInfo.tokens`). The UI sends them in
   * place of the plain locations.
   */
  tokens?: Record<string, string>;
  /**
   * #340: how the move was asked for: a drop (`drag`, previewed with CSS `order`) or
   * ⌘/Ctrl+Alt+↑/↓ (`key`, previewed the same way when the parent is flex/grid).
   */
  via?: "drag" | "key";
  /**
   * #340: the element and that sibling come from the same source line (a list rendered
   * with `.map`): nothing was previewed, and moving one item means reordering the data.
   */
  list?: boolean;
}

/**
 * UI → app (#340): the move landed in the source (or was refused): drop the CSS `order`
 * the overlay set to preview it. Other design previews stay.
 */
export interface ClearOrderMessage {
  type: "inspa:clear-order";
  version: typeof PROTOCOL_VERSION;
}

/**
 * UI → app (#340): move the selection one place up (`-1`) or down (`1`) among its siblings
 * (⌘/Ctrl+Alt+↑/↓ pressed while the UI has focus). The overlay answers with
 * `inspa:reorder-preview` (`via: "key"`), as when the key is pressed in the app.
 */
export interface MoveSelectionMessage {
  type: "inspa:move-selection";
  version: typeof PROTOCOL_VERSION;
  dir: -1 | 1;
}

/** UI → app: drop every design-mode preview (inline styles, CSS order) the overlay applied. */
export interface DiscardPreviewMessage {
  type: "inspa:discard-preview";
  version: typeof PROTOCOL_VERSION;
}

/**
 * UI → app (#188): report the computed styles of the element stamped `src`
 * (+ `usage`). When the exact stamp is gone (the edit moved lines), the same
 * component + tag nearest that line in the same file is used. The overlay
 * waits up to ~3 s for the app to render it.
 */
export interface InspectMessage {
  type: "inspa:inspect";
  version: typeof PROTOCOL_VERSION;
  /** Echoed back in the answer. */
  requestId: string;
  src: string;
  usage?: string;
  component?: string;
  tag?: string;
}

/** App → UI: the answer to `inspa:inspect`, sent only to the origin that asked. */
export interface StylesMessage {
  type: "inspa:styles";
  version: typeof PROTOCOL_VERSION;
  requestId: string;
  /** False when no matching element was found. */
  found: boolean;
  /** `data-inspa-src` of the element found. */
  src?: string;
  styles?: InspaStyles;
  /** Accessibility facts of the element found (#281), so the board can flag a contrast regression. */
  a11y?: A11yFacts;
}

/** This file's messages by direction: ../protocol.ts builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export type StylesToUiMessage = StylesMessage | StylePreviewMessage | ReorderPreviewMessage | ComputedStyleMessage;
export type StylesToOverlayMessage = InspectMessage | DiscardPreviewMessage | ClearOrderMessage | MoveSelectionMessage | StylePreviewMessage;
