/**
 * The fidelity dial's message (#447, FR-18; master doc › E15): the UI tells a frame's overlay to draw the app at Lo-fi,
 * Mid or Real. A view only: nothing in the app's code changes. The layer's stylesheet (`@inspa/kit/fidelity.css`) comes
 * in the message because the overlay runs in the user's app and carries no copy of its own.
 */
import { z } from "zod";
import { VersionSchema } from "./version.js";

export const FidelityMessageSchema = z.object({
  type: z.literal("inspa:fidelity"),
  version: VersionSchema,
  level: z.enum(["lo-fi", "mid", "real"]),
  /** The text of fidelity.css; left out at Real. */
  css: z.string().max(100_000).optional(),
});
export type FidelityMessage = z.infer<typeof FidelityMessageSchema>;

export const FidelityToOverlayMessageSchema = FidelityMessageSchema;
export type FidelityToOverlayMessage = z.infer<typeof FidelityToOverlayMessageSchema>;
