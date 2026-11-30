/**
 * The landed wash inside the frame (#510, #63; master doc › Polish › Motion spec "Agent lands", "Undo, redo"): the UI
 * says a step landed, or Undo / Redo moved the session, and the overlay washes exactly the element at `src` once
 * (`.k-landed` blue, `.k-undone` grey).
 */
import { z } from "zod";
import { VersionSchema } from "./version.js";

export const LandedMessageSchema = z.object({
  type: z.literal("inspa:landed"),
  version: VersionSchema,
  /** The element's `data-inspa-src` (`file:line:column`). */
  src: z.string().min(1).max(512),
  kind: z.enum(["landed", "undone"]),
});
export type LandedMessage = z.infer<typeof LandedMessageSchema>;

export const LandedToOverlayMessageSchema = LandedMessageSchema;
