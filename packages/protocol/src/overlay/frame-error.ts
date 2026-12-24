/** Overlay protocol: the page crashed (FR-8, #442). */

import { z } from "zod";
import { FRAME_ERROR_MESSAGE_MAX, FRAME_ERROR_STACK_MAX, FrameSourceSchema } from "../frame-status.js";
import { VersionSchema } from "./version.js";

/**
 * App → UI (FR-8): the page threw and nothing caught it (an uncaught error, an unhandled rejection, or React's root
 * error), or a React error boundary caught it and shows its fallback instead of the screen. Posted once per distinct error per page load, to the origin that said `inspa:hello`. `source` is where it was
 * thrown in the project's own files, when the runtime source mapping could read it; `stack` is the browser's, cut to
 * {@link FRAME_ERROR_STACK_MAX}, and empty when the thrown value had none (a rejected string).
 */
export const FrameErrorMessageSchema = z.object({
  type: z.literal("inspa:frame-error"),
  version: VersionSchema,
  /** `TypeError: items is undefined`. */
  message: z.string().min(1).max(FRAME_ERROR_MESSAGE_MAX),
  stack: z.string().max(FRAME_ERROR_STACK_MAX),
  source: FrameSourceSchema.optional(),
  /**
   * `error`: an uncaught throw; `rejection`: an unhandled promise rejection; `boundary`: an error a React error
   * boundary caught (the page shows the boundary's fallback, not the screen).
   */
  via: z.enum(["error", "rejection", "boundary"]).optional(),
  /** The page had just taken new code: the change may be half made. */
  afterUpdate: z.boolean().optional(),
});
export type FrameErrorMessage = z.infer<typeof FrameErrorMessageSchema>;

/** App → UI: the page that crashed shows its screen again, with no new load (a retry, a hot update, another route). */
export const FrameShownMessageSchema = z.object({ type: z.literal("inspa:frame-shown"), version: VersionSchema });
export type FrameShownMessage = z.infer<typeof FrameShownMessageSchema>;

/**
 * App → UI: the page has nothing of its screen to show just now (it is blank, or the server answered with an error), before
 * it is known whether it crashed: it may be about to load again. `inspa:frame-shown`, a new load that says nothing, or
 * `inspa:frame-error` follows.
 */
export const FrameGoneMessageSchema = z.object({
  type: z.literal("inspa:frame-gone"),
  version: VersionSchema,
  /** The page had just taken new code. */
  afterUpdate: z.boolean().optional(),
});
export type FrameGoneMessage = z.infer<typeof FrameGoneMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` from this. */
export const FrameErrorToUiMessageSchema = z.discriminatedUnion("type", [FrameErrorMessageSchema, FrameShownMessageSchema, FrameGoneMessageSchema]);
export type FrameErrorToUiMessage = z.infer<typeof FrameErrorToUiMessageSchema>;
