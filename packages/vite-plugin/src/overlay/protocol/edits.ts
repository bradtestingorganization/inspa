/** Inspa overlay protocol: edit marks and inline text editing. Re-exported by `../protocol.ts`; see its header for the rules. */

import { PROTOCOL_VERSION, type InspaStyles } from "./core.js";

/** One changed file of an option (#272): new-side line ranges (inclusive) from its diff. */
export interface EditMark {
  file: string;
  lines: Array<[number, number]>;
  /** The file is outside the selected component ("⚠ also changed" colour). */
  outside?: boolean;
}

/** UI → app (#272): outline the elements on these changed lines. `marks: []` removes them. */
export interface MarkEditsMessage {
  type: "inspa:mark-edits";
  version: typeof PROTOCOL_VERSION;
  /** Echoed back in `inspa:edits`. */
  requestId: string;
  marks: EditMark[];
  /**
   * Scroll the first outlined element into view, once per request (#168: the variant board's
   * scaled tiles, which the board can't scroll itself). Waits for the element if the app renders late.
   */
  scroll?: boolean;
}

/** One outlined element (all DOM instances of one stamp share a key and a badge number). */
export interface EditedElement {
  /** `src|usage`. */
  key: string;
  /** Badge number, 1-based. */
  n: number;
  src: string;
  usage?: string;
  component: string;
  tag: string;
  outside: boolean;
  /** How many DOM elements carry this stamp. */
  count: number;
  styles?: InspaStyles;
}

/** App → UI (#272): the elements `inspa:mark-edits` outlined, sent to the asking origin only. */
export interface EditsMessage {
  type: "inspa:edits";
  version: typeof PROTOCOL_VERSION;
  requestId: string;
  edits: EditedElement[];
}

/** UI → app (#272): each badge's hover text, one line per changed property. */
export interface EditDetailsMessage {
  type: "inspa:edit-details";
  version: typeof PROTOCOL_VERSION;
  details: Array<{ key: string; lines: string[] }>;
}

/** App → UI (#236): the designer double-clicked the selected element to edit its text. */
export interface TextRequestMessage {
  type: "inspa:text-request";
  version: typeof PROTOCOL_VERSION;
  src: string;
  usage?: string;
  /** The element's text as shown, whitespace collapsed. */
  text: string;
  /** #337: elements on the page with the same stamp showing the same text (at least 1). */
  count?: number;
}

/**
 * UI → app: start editing the selection's text in place, as a double-click on it does (the element bar's
 * Edit text). The overlay answers with the usual `inspa:text-request` when `src` is still the selection.
 */
export interface TextAskMessage {
  type: "inspa:text-ask";
  version: typeof PROTOCOL_VERSION;
  src: string;
}

/** UI → app (#236): the text is static in the source; make the element editable. */
export interface TextBeginMessage {
  type: "inspa:text-begin";
  version: typeof PROTOCOL_VERSION;
  src: string;
}

/** App → UI (#236): the designer finished typing (Enter or blur). */
export interface TextCommitMessage {
  type: "inspa:text-commit";
  version: typeof PROTOCOL_VERSION;
  src: string;
  usage?: string;
  text: string;
  /** The text before editing, so the server can check the source still matches. */
  before: string;
}

/** App → UI (#236): editing ended without a change (Escape, or the same text). */
export interface TextCancelMessage {
  type: "inspa:text-cancel";
  version: typeof PROTOCOL_VERSION;
  src: string;
}

/** UI → app (#236): the edit failed; put the element's original text back. */
export interface TextRevertMessage {
  type: "inspa:text-revert";
  version: typeof PROTOCOL_VERSION;
  src: string;
}

/** This file's messages by direction: ../protocol.ts builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export type EditsToUiMessage = TextRequestMessage | TextCommitMessage | TextCancelMessage | EditsMessage;
export type EditsToOverlayMessage = TextAskMessage | TextBeginMessage | TextRevertMessage | MarkEditsMessage | EditDetailsMessage;
