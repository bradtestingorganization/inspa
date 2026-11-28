/** Inspa overlay protocol: saved review-thread anchors (#941). Re-exported by `../protocol.ts`; see its header for the rules. */

import { PROTOCOL_VERSION } from "./core.js";

/** At most this many saved-thread pins are drawn (#941). */
export const MAX_THREAD_ANCHORS = 200;

/** A saved review thread's anchor (#941): Cloud's #178 `Anchor` plus the thread id and its pin number. */
export interface ThreadAnchor {
  id: string;
  /** The number on the pin. */
  n: number;
  src: string | null;
  component: string | null;
  cssPath: string | null;
  text: string | null;
  /** Where on the element the pin sits, fractions 0..1 of its box (default the top-left corner). */
  position?: { x: number; y: number } | null;
}

/**
 * UI → app (#941): re-attach the pins of these saved threads (replaces the previous set; `[]`
 * removes them). The overlay finds each element with the #178 rules (../anchors.ts: src, then
 * component, then text), draws a numbered pin on it, follows it through re-renders, and answers
 * `inspa:anchors-result` to the asking origin, again whenever the outcome changes.
 */
export interface AnchorsMessage {
  type: "inspa:anchors";
  version: typeof PROTOCOL_VERSION;
  anchors: ThreadAnchor[];
}

/** App → UI (#941): which saved threads' elements are on this page now, and which are not. */
export interface AnchorsResultMessage {
  type: "inspa:anchors-result";
  version: typeof PROTOCOL_VERSION;
  url: string;
  found: Array<{ id: string; by: "src" | "component" | "text"; confidence: number }>;
  /** Thread ids whose element is not on this page ("element not found"). */
  missing: string[];
}

/** This file's messages by direction: ../protocol.ts builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export type AnchorsToUiMessage = AnchorsResultMessage;
export type AnchorsToOverlayMessage = AnchorsMessage;
