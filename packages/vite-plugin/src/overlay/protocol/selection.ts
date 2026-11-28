/** Inspa overlay protocol: hover, selection, pins and highlighting. Re-exported by `../protocol.ts`; see its header for the rules. */

import { PROTOCOL_VERSION, type InspaElementInfo, type InspaRect, type InspaSource } from "./core.js";

/** Hovered element changed while select mode is on (`null` when leaving all stamped elements). */
export interface HoverMessage {
  type: "inspa:hover";
  version: typeof PROTOCOL_VERSION;
  element: InspaElementInfo | null;
}

/** The designer clicked an element. Flat fields so the UI can read `msg.src` directly. */
export interface SelectMessage extends InspaElementInfo {
  type: "inspa:select";
  version: typeof PROTOCOL_VERSION;
  /**
   * Set when the overlay re-found the selection after a hot reload or page
   * reload instead of the designer clicking: `kept` (same element and line),
   * `moved` (same element, its stamped line changed). Absent for a click.
   */
  restored?: "kept" | "moved";
  /** The element's `LayerNode.id` in `inspa:tree` (#235). */
  nodeId?: string;
  /**
   * Multi-select (#257): every selected element, oldest first, when more than one
   * is selected (shift-click). The flat fields are the primary (the last one
   * added), which is also the last entry here. Absent for a single selection, so
   * a parent that doesn't know it simply sees a single select of the primary.
   */
  multi?: SelectedElement[];
  /**
   * Select matching (#445): set on the `inspa:select` that answers an
   * `inspa:select-matching`. `total` is how many elements matched on this page
   * (the selection holds at most `MAX_SELECTION` of them; 1 = no other match).
   */
  matching?: { scope: "line" | "component"; total: number };
}

/**
 * UI → app (#445): select every element on this page matching the primary selection
 * (see ./matching.ts): `line` (default) = the same source location and call site, e.g.
 * every row of a `.map`; `component` = every instance of the component from any call
 * site. Answered with the usual `inspa:select` (a multi-selection) carrying `matching`.
 * Ignored with nothing selected.
 */
export interface SelectMatchingMessage {
  type: "inspa:select-matching";
  version: typeof PROTOCOL_VERSION;
  scope?: "line" | "component";
}

/** One element of a multi-selection (#257). */
export interface SelectedElement extends InspaElementInfo {
  nodeId?: string;
}

/** At most this many elements can be selected at once (#257). */
export const MAX_SELECTION = 20;

/**
 * The selected element is gone after a hot reload or page reload (the agent
 * removed it, or it could not be matched any more). The overlay has cleared
 * its selection; the UI should ask the designer to click again.
 */
export interface SelectionLostMessage {
  type: "inspa:selection-lost";
  version: typeof PROTOCOL_VERSION;
  /** What was selected before. */
  previous: { src: string; component: string; label: string; usage?: string };
}

/** Selection cleared (Esc, or `inspa:clear`, or mode turned off). */
export interface DeselectMessage {
  type: "inspa:deselect";
  version: typeof PROTOCOL_VERSION;
}

/** Where a reviewer's pin sits: enough to find the element again on a later build. */
export interface PinAnchor {
  /** `data-inspa-src` of the nearest stamped element: `file:line:col`. */
  src: string;
  /** Parsed `src`, or null if it was malformed. */
  source: InspaSource | null;
  component: string;
  usage?: string;
  tag: string;
  /** Short CSS path to the element, e.g. `main > table > tbody > tr:nth-of-type(2) > td:nth-of-type(1)`. */
  path: string;
  /** The element's text, whitespace collapsed, at most 120 characters. */
  text: string;
  /** Click position inside the element's box, as fractions 0..1 of its width and height. */
  offset: { x: number; y: number };
}

/** App → UI, in `comment` mode: the reviewer clicked to drop a pin. */
export interface PinMessage {
  type: "inspa:pin";
  version: typeof PROTOCOL_VERSION;
  /** `location.href` of the app when the pin was made. */
  url: string;
  anchor: PinAnchor;
  /** Element box in the app's viewport, for drawing the pin right away. */
  rect: InspaRect;
}

/** UI → app: clear the current selection. */
export interface ClearMessage {
  type: "inspa:clear";
  version: typeof PROTOCOL_VERSION;
}

/**
 * UI → app (#187): outline the element the designer selected in the main app,
 * inside a variant (a different dev server, where it can't be "selected").
 * `src: null` removes the outline. Not a selection: nothing is posted back.
 */
export interface HighlightMessage {
  type: "inspa:highlight";
  version: typeof PROTOCOL_VERSION;
  src: string | null;
  usage?: string;
  /** Used to re-find the element when the agent moved it to another line. */
  component?: string;
  tag?: string;
}

/** UI → app (Ink v8, I4): a faint spark wash on the element the agent is working on; `src: null` clears it. */
export interface GlintMessage {
  type: "inspa:glint";
  version: typeof PROTOCOL_VERSION;
  src: string | null;
}

/**
 * UI → app (#210): select the element stamped at `src`, a call site
 * (`data-inspa-usage`, e.g. from the Components tab) or a source location
 * (`data-inspa-src`); `file:line` without a column matches any column. The
 * element is scrolled into view and the usual `inspa:select` follows. When no
 * element on the page matches, the overlay answers `inspa:select-missing`.
 */
export interface SelectSrcMessage {
  type: "inspa:select-src";
  version: typeof PROTOCOL_VERSION;
  src: string;
  /**
   * Find instances (#338): select EVERY element on the page rendered from any of
   * these call sites (`data-inspa-usage`), as one multi-selection (at most
   * `MAX_SELECTION`). `src` is what `inspa:select-missing` names when none is here.
   */
  srcs?: string[];
}

/**
 * UI → app (Ink v8, one canvas): which element is at this point of the page (viewport CSS px)? The canvas asks it of
 * an overview frame when the designer clicks into it, then focuses that screen with the element selected. Nothing is
 * selected here; the answer is `inspa:hit`.
 */
export interface HitTestMessage {
  type: "inspa:hit-test";
  version: typeof PROTOCOL_VERSION;
  x: number;
  y: number;
  /** Echoed back, so the asker can match the answer. */
  id: string;
}

/** App → UI (Ink v8): the stamped element at an `inspa:hit-test` point (its `data-inspa-src`), or null. */
export interface HitMessage {
  type: "inspa:hit";
  version: typeof PROTOCOL_VERSION;
  id: string;
  src: string | null;
  /** `<Component>` or the tag, for the composer's chip while the focus opens. */
  label: string | null;
}

/** App → UI (#210): nothing on the current page matches an `inspa:select-src`. */
export interface SelectMissingMessage {
  type: "inspa:select-missing";
  version: typeof PROTOCOL_VERSION;
  src: string;
}

/** One selected element's locations as the page can prove them now (see `InspaElementInfo`). */
export interface SelectionProofItem {
  src: string;
  usage?: string;
  rev?: Record<string, string>;
  tokens?: Record<string, string>;
}

/**
 * App → UI (#1586): the selected elements' locations as the page can prove them now, posted when
 * that changes without a new `inspa:select` (a hot update the page applied: the text its stamps
 * are true of, and with it the tokens, moved on). The UI shares it with the server
 * (`PUT /api/selection`), which re-binds the selection to the text the page now shows.
 */
export interface SelectionProofMessage {
  type: "inspa:selection-proof";
  version: typeof PROTOCOL_VERSION;
  /** The primary. */
  element: SelectionProofItem;
  /** The other elements of a multi-selection, oldest first. */
  extras: SelectionProofItem[];
}

/** This file's messages by direction: ../protocol.ts builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export type SelectionToUiMessage = HoverMessage | SelectMessage | DeselectMessage | SelectionLostMessage | PinMessage | SelectMissingMessage | SelectionProofMessage | HitMessage;
export type SelectionToOverlayMessage = ClearMessage | HighlightMessage | SelectSrcMessage | SelectMatchingMessage | HitTestMessage | GlintMessage;
