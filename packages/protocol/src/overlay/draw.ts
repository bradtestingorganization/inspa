/** Overlay protocol: Draw on the page (#734). */

import { z } from "zod";
import { VersionSchema } from "./version.js";

/** One visible stamped element (#734), for hit-testing drawn marks: its viewport rect in CSS px. */
export const MarkBoxSchema = z.object({
  src: z.string(),
  tag: z.string(),
  component: z.string().optional(),
  usage: z.string().optional(),
  /** Which of the elements written at `src` it is, counting those out of sight too (a list's rows); absent for the first. */
  copy: z.number().int().optional(),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});
export type MarkBox = z.infer<typeof MarkBoxSchema>;

/** UI → app (#734): send `inspa:boxes` (answered to this origin only). */
export const GetBoxesMessageSchema = z.object({
  type: z.literal("inspa:get-boxes"),
  version: VersionSchema,
  requestId: z.string(),
});
export type GetBoxesMessage = z.infer<typeof GetBoxesMessageSchema>;

/**
 * App → UI (#734): the page's visible stamped elements, document order (outer before inner). After the first ask the
 * page also sends them unasked (`requestId` "") whenever they changed.
 */
export const BoxesMessageSchema = z.object({
  type: z.literal("inspa:boxes"),
  version: VersionSchema,
  requestId: z.string(),
  scrollX: z.number(),
  scrollY: z.number(),
  /** The frame's viewport size in CSS px. */
  width: z.number(),
  height: z.number(),
  boxes: z.array(MarkBoxSchema),
  /** True when the page had more visible stamped elements than the overlay sends. */
  truncated: z.boolean().optional(),
  /** True while elements on the page still wait for their source (a source map is loading): more boxes follow. */
  pending: z.boolean().optional(),
});
export type BoxesMessage = z.infer<typeof BoxesMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export const DrawToUiMessageSchema = BoxesMessageSchema;
export type DrawToUiMessage = z.infer<typeof DrawToUiMessageSchema>;
export const DrawToOverlayMessageSchema = GetBoxesMessageSchema;
export type DrawToOverlayMessage = z.infer<typeof DrawToOverlayMessageSchema>;
