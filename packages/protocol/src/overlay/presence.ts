/** Overlay protocol: live presence on previews (#739). */

import { z } from "zod";
import { VersionSchema } from "./version.js";

/** A cursor on the page (#739): page coordinates, and the stamped element under it when there is one. */
export const PointerCursorSchema = z.object({
  x: z.number(),
  y: z.number(),
  /** `src` + index among the elements with that src (document order) + position in its box, 0..1. */
  anchor: z.object({ src: z.string(), n: z.number(), fx: z.number(), fy: z.number() }).optional(),
});
export type PointerCursor = z.infer<typeof PointerCursorSchema>;

/** UI → app (#739): post `inspa:pointer` to this origin while the pointer moves (`on: false` stops). */
export const WatchPointerMessageSchema = z.object({
  type: z.literal("inspa:watch-pointer"),
  version: VersionSchema,
  on: z.boolean(),
});
export type WatchPointerMessage = z.infer<typeof WatchPointerMessageSchema>;

/** App → UI (#739): where the pointer is on the page; `null` when it left the page. */
export const PointerMessageSchema = z.object({
  type: z.literal("inspa:pointer"),
  version: VersionSchema,
  cursor: PointerCursorSchema.nullable(),
});
export type PointerMessage = z.infer<typeof PointerMessageSchema>;

/** Someone else's cursor (#739). */
export const PeerCursorSchema = PointerCursorSchema.extend({
  id: z.string(),
  name: z.string(),
  color: z.string(),
});
export type PeerCursor = z.infer<typeof PeerCursorSchema>;

/** UI → app (#739): draw these people's cursors (replaces the previous list; `[]` clears). */
export const PeerCursorsMessageSchema = z.object({
  type: z.literal("inspa:peer-cursors"),
  version: VersionSchema,
  cursors: z.array(PeerCursorSchema),
});
export type PeerCursorsMessage = z.infer<typeof PeerCursorsMessageSchema>;

/**
 * What someone else has selected (#63): the element's `data-inspa-src`, which of the elements with that src it is
 * (document order; the first when absent), and the name its chip shows (the component's).
 */
export const PeerSelectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
  src: z.string(),
  n: z.number().int().nonnegative().optional(),
  label: z.string().optional(),
});
export type PeerSelection = z.infer<typeof PeerSelectionSchema>;

/**
 * UI → app (#63, the master doc's C08): draw these people's selections, each in their person colour with a chip
 * "Name · Component" (replaces the previous list; `[]` clears).
 */
export const PeerSelectionsMessageSchema = z.object({
  type: z.literal("inspa:peer-selections"),
  version: VersionSchema,
  selections: z.array(PeerSelectionSchema),
});
export type PeerSelectionsMessage = z.infer<typeof PeerSelectionsMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export const PresenceToUiMessageSchema = PointerMessageSchema;
export type PresenceToUiMessage = z.infer<typeof PresenceToUiMessageSchema>;
export const PresenceToOverlayMessageSchema = z.discriminatedUnion("type", [
  WatchPointerMessageSchema,
  PeerCursorsMessageSchema,
  PeerSelectionsMessageSchema,
]);
export type PresenceToOverlayMessage = z.infer<typeof PresenceToOverlayMessageSchema>;
