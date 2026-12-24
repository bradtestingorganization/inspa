/** Overlay protocol: edit marks and inline text editing. */

import { z } from "zod";
import { InspaStylesSchema } from "./core.js";
import { VersionSchema } from "./version.js";

/** One changed file of an option (#272): new-side line ranges (inclusive) from its diff. */
export const EditMarkSchema = z.object({
  file: z.string(),
  lines: z.array(z.tuple([z.number(), z.number()])),
  /** The file is outside the selected component ("⚠ also changed" colour). */
  outside: z.boolean().optional(),
});
export type EditMark = z.infer<typeof EditMarkSchema>;

/** UI → app (#272): outline the elements on these changed lines. `marks: []` removes them. */
export const MarkEditsMessageSchema = z.object({
  type: z.literal("inspa:mark-edits"),
  version: VersionSchema,
  /** Echoed back in `inspa:edits`. */
  requestId: z.string(),
  marks: z.array(EditMarkSchema),
  /**
   * Scroll the first outlined element into view, once per request (#168: the variant board's
   * scaled tiles, which the board can't scroll itself). Waits for the element if the app renders late.
   */
  scroll: z.boolean().optional(),
});
export type MarkEditsMessage = z.infer<typeof MarkEditsMessageSchema>;

/** One outlined element (all DOM instances of one stamp share a key and a badge number). */
export const EditedElementSchema = z.object({
  /** `src|usage`. */
  key: z.string(),
  /** Badge number, 1-based. */
  n: z.number(),
  src: z.string(),
  usage: z.string().optional(),
  component: z.string(),
  tag: z.string(),
  outside: z.boolean(),
  /** How many DOM elements carry this stamp. */
  count: z.number(),
  styles: InspaStylesSchema.optional(),
});
export type EditedElement = z.infer<typeof EditedElementSchema>;

/** App → UI (#272): the elements `inspa:mark-edits` outlined, sent to the asking origin only. */
export const EditsMessageSchema = z.object({
  type: z.literal("inspa:edits"),
  version: VersionSchema,
  requestId: z.string(),
  edits: z.array(EditedElementSchema),
});
export type EditsMessage = z.infer<typeof EditsMessageSchema>;

/** UI → app (#272): each badge's hover text, one line per changed property. */
export const EditDetailsMessageSchema = z.object({
  type: z.literal("inspa:edit-details"),
  version: VersionSchema,
  details: z.array(z.object({ key: z.string(), lines: z.array(z.string()) })),
});
export type EditDetailsMessage = z.infer<typeof EditDetailsMessageSchema>;

/** App → UI (#236): the designer double-clicked the selected element to edit its text. */
export const TextRequestMessageSchema = z.object({
  type: z.literal("inspa:text-request"),
  version: VersionSchema,
  src: z.string(),
  usage: z.string().optional(),
  /** The element's text as shown, whitespace collapsed. */
  text: z.string(),
  /** #337: elements on the page with the same stamp showing the same text (at least 1). */
  count: z.number().optional(),
});
export type TextRequestMessage = z.infer<typeof TextRequestMessageSchema>;

/**
 * UI → app: start editing the selection's text in place, as a double-click on it does (the element bar's
 * Edit text). The overlay answers with the usual `inspa:text-request` when `src` is still the selection.
 */
export const TextAskMessageSchema = z.object({
  type: z.literal("inspa:text-ask"),
  version: VersionSchema,
  src: z.string(),
});
export type TextAskMessage = z.infer<typeof TextAskMessageSchema>;

/** UI → app (#236): the text is static in the source; make the element editable. */
export const TextBeginMessageSchema = z.object({
  type: z.literal("inspa:text-begin"),
  version: VersionSchema,
  src: z.string(),
  /** What the designer typed before the element could take it: it stands in for the text, the caret after it. */
  typed: z.string().optional(),
  /** They had finished too (Enter or Escape): commit it at once. */
  done: z.boolean().optional(),
});
export type TextBeginMessage = z.infer<typeof TextBeginMessageSchema>;

/** App → UI (#236): the designer finished typing (Enter, Escape or blur: OV-9, Esc keeps the text). */
export const TextCommitMessageSchema = z.object({
  type: z.literal("inspa:text-commit"),
  version: VersionSchema,
  src: z.string(),
  usage: z.string().optional(),
  text: z.string(),
  /** The text before editing, so the server can check the source still matches. */
  before: z.string(),
});
export type TextCommitMessage = z.infer<typeof TextCommitMessageSchema>;

/** App → UI (#236): editing ended without a change (the same or empty text, or a mode switch dropped it). */
export const TextCancelMessageSchema = z.object({
  type: z.literal("inspa:text-cancel"),
  version: VersionSchema,
  src: z.string(),
});
export type TextCancelMessage = z.infer<typeof TextCancelMessageSchema>;

/**
 * UI → app (#236): the edit failed; put the element's original text back. `undone`: it was undone instead, which the page
 * can miss when it never rendered the new text: then its own render changes nothing, and the typed words would stay.
 */
export const TextRevertMessageSchema = z.object({
  type: z.literal("inspa:text-revert"),
  version: VersionSchema,
  src: z.string(),
  undone: z.boolean().optional(),
});
export type TextRevertMessage = z.infer<typeof TextRevertMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export const EditsToUiMessageSchema = z.discriminatedUnion("type", [
  TextRequestMessageSchema,
  TextCommitMessageSchema,
  TextCancelMessageSchema,
  EditsMessageSchema,
]);
export type EditsToUiMessage = z.infer<typeof EditsToUiMessageSchema>;
export const EditsToOverlayMessageSchema = z.discriminatedUnion("type", [
  TextAskMessageSchema,
  TextBeginMessageSchema,
  TextRevertMessageSchema,
  MarkEditsMessageSchema,
  EditDetailsMessageSchema,
]);
export type EditsToOverlayMessage = z.infer<typeof EditsToOverlayMessageSchema>;
