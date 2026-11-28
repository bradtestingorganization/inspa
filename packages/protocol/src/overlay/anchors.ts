/** Overlay protocol: saved review-thread anchors (#941). */

import { z } from "zod";
import { VersionSchema } from "./version.js";

/** A saved review thread's anchor (#941): Cloud's #178 `Anchor` plus the thread id and its pin number. */
export const ThreadAnchorSchema = z.object({
  id: z.string(),
  /** The number on the pin. */
  n: z.number(),
  src: z.string().nullable(),
  component: z.string().nullable(),
  cssPath: z.string().nullable(),
  text: z.string().nullable(),
  /** Where on the element the pin sits, fractions 0..1 of its box (default the top-left corner). */
  position: z.object({ x: z.number(), y: z.number() }).nullable().optional(),
});
export type ThreadAnchor = z.infer<typeof ThreadAnchorSchema>;

/**
 * UI → app (#941): re-attach the pins of these saved threads (replaces the previous set; `[]`
 * removes them). The overlay finds each element with the #178 rules (src, then component, then
 * text), draws a numbered pin on it, follows it through re-renders, and answers
 * `inspa:anchors-result` to the asking origin, again whenever the outcome changes.
 */
export const AnchorsMessageSchema = z.object({
  type: z.literal("inspa:anchors"),
  version: VersionSchema,
  anchors: z.array(ThreadAnchorSchema),
});
export type AnchorsMessage = z.infer<typeof AnchorsMessageSchema>;

/** App → UI (#941): which saved threads' elements are on this page now, and which are not. */
export const AnchorsResultMessageSchema = z.object({
  type: z.literal("inspa:anchors-result"),
  version: VersionSchema,
  url: z.string(),
  found: z.array(z.object({ id: z.string(), by: z.enum(["src", "component", "text"]), confidence: z.number() })),
  /** Thread ids whose element is not on this page ("element not found"). */
  missing: z.array(z.string()),
});
export type AnchorsResultMessage = z.infer<typeof AnchorsResultMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export const AnchorsToUiMessageSchema = AnchorsResultMessageSchema;
export type AnchorsToUiMessage = z.infer<typeof AnchorsToUiMessageSchema>;
export const AnchorsToOverlayMessageSchema = AnchorsMessageSchema;
export type AnchorsToOverlayMessage = z.infer<typeof AnchorsToOverlayMessageSchema>;
