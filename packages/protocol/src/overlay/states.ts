/** Overlay protocol: forced interaction and ARIA states. */

import { z } from "zod";
import { ARIA_STATES, FORCED_STATES } from "./constants.js";
import { VersionSchema } from "./version.js";

/** ARIA/form states (#368): one of `ARIA_STATES`. */
export const AriaStateSchema = z.enum(ARIA_STATES);
export type AriaState = z.infer<typeof AriaStateSchema>;

/** Every state the overlay can force on the selection (#265, #368): one of `FORCED_STATES`. */
export const ForcedStateSchema = z.enum(FORCED_STATES);
export type ForcedState = z.infer<typeof ForcedStateSchema>;

/** One stylesheet rule that styles a forced state (#265). */
export const StateRuleSchema = z.object({
  /** The rule's own selector (one of its comma-separated parts), e.g. `.btn--primary:hover`. */
  selector: z.string(),
  /** Root-relative file of the stylesheet (`src/components/Button.css`), when the dev server says. */
  file: z.string().optional(),
  /**
   * True when the element is the rule's ancestor, not its subject (#368): `.card:hover .title`
   * for a selected `.card`. It shows the state's effect inside; a change to the element's own
   * style never goes into it.
   */
  inside: z.literal(true).optional(),
});
export type StateRule = z.infer<typeof StateRuleSchema>;

/**
 * UI → app (#265): force an interaction state on the selected element(s), or
 * `null` to restore normal rendering. Answered with `inspa:computed-style`.
 *
 * `src` (+ `usage`, `component`, `tag`, found as for `inspa:inspect`) names the
 * element to force when the selection lives in the editor rather than in the
 * overlay (editor 2 selects through `inspa:get-boxes`, so the overlay has no
 * selection of its own, #1685). Left out, the overlay's own selection is forced.
 */
export const ForceStateMessageSchema = z.object({
  type: z.literal("inspa:force-state"),
  version: VersionSchema,
  state: ForcedStateSchema.nullable(),
  src: z.string().optional(),
  usage: z.string().optional(),
  component: z.string().optional(),
  tag: z.string().optional(),
});
export type ForceStateMessage = z.infer<typeof ForceStateMessageSchema>;

/**
 * UI → app (MO-3, #1753): play the named element's enter or exit animation again, writing nothing. Enter hides the
 * element for one style flush so its animation starts over; exit hides it the way the app does (`<dialog>` closes, a
 * popover hides, `data-state` says closed, its class or `hidden` is set), then shows it again after `ms`. The element is found as for `inspa:force-state`.
 */
export const MotionReplayMessageSchema = z.object({
  type: z.literal("inspa:motion-replay"),
  version: VersionSchema,
  which: z.enum(["enter", "exit"]),
  src: z.string().min(1),
  usage: z.string().optional(),
  component: z.string().optional(),
  tag: z.string().optional(),
  /** Which of the rows that share the source. */
  nth: z.number().int().min(0).optional(),
  /** The class the app hides it with, when that is how it leaves. */
  hiddenClass: z
    .string()
    .regex(/^[\w-]{1,100}$/)
    .optional(),
  /** How long the exit plays before the element comes back (its duration plus delay); default 400. */
  ms: z.number().min(0).max(10_000).optional(),
});
export type MotionReplayMessage = z.infer<typeof MotionReplayMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `UiToOverlayMessage` from these (it sends nothing to the UI). */
export const StatesToOverlayMessageSchema = z.discriminatedUnion("type", [ForceStateMessageSchema, MotionReplayMessageSchema]);
export type StatesToOverlayMessage = z.infer<typeof StatesToOverlayMessageSchema>;
