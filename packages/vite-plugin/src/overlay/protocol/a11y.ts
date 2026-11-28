/** Inspa overlay protocol: accessibility facts and focus order. Re-exported by `../protocol.ts`; see its header for the rules. */

import { PROTOCOL_VERSION } from "./core.js";

/**
 * What the overlay knows about an element's accessibility (#281). Raw facts only:
 * the contrast ratio and token names are computed by the UI.
 */
export interface A11yFacts {
  /** Computed `color`. */
  color: string;
  /** Computed `background-color` of the element, then of each ancestor up to the first opaque one, innermost first. */
  backgrounds: string[];
  /** True when the element or an ancestor before the opaque one has a `background-image` (contrast is then approximate). */
  backgroundImage?: boolean;
  /** Computed `font-size` / `font-weight`. */
  fontSize: string;
  fontWeight: string;
  /** Accessible name (simplified accname: aria-labelledby, aria-label, label, alt, text, title), whitespace collapsed. */
  name: string;
  /** Where the name came from: `aria-labelledby`, `aria-label`, `label`, `alt`, `contents`, `title`, `placeholder`, or `none`. */
  nameFrom: string;
  /** ARIA role, explicit or implied by the tag (`button`, `link`, `textbox`, `img`, …), or `generic`. */
  role: string;
  /** True when the element is a control or image that needs a name and has none. */
  missingLabel: boolean;
  /** Reachable with Tab (natively focusable or `tabindex >= 0`, not disabled, rendered). */
  focusable: boolean;
  /** The element's `tabIndex`. */
  tabIndex: number;
}

/** App → UI (#281): accessibility facts for an element (the primary selection, or the one `inspa:get-a11y` named). */
export interface A11yMessage {
  type: "inspa:a11y";
  version: typeof PROTOCOL_VERSION;
  src: string;
  usage?: string;
  facts: A11yFacts;
}

/** UI → app (#281): send `inspa:a11y` for the selected element again (after an edit, once hot reload has landed). */
export interface GetA11yMessage {
  type: "inspa:get-a11y";
  version: typeof PROTOCOL_VERSION;
}

/** UI → app (#281): show (`on: true`) or hide the tab-order numbers on the page's focusable elements. */
export interface FocusOrderMessage {
  type: "inspa:focus-order";
  version: typeof PROTOCOL_VERSION;
  on: boolean;
}

/** This file's messages by direction: ../protocol.ts builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export type A11yToUiMessage = A11yMessage;
export type A11yToOverlayMessage = GetA11yMessage | FocusOrderMessage;
