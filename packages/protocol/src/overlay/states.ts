/** Overlay protocol: forced interaction and ARIA states. */

import { z } from "zod";
import { VersionSchema } from "./version.js";

/** Interaction states the overlay can force on the selection (#265). */
export const INTERACTION_STATES = ["hover", "focus-visible", "active", "disabled"] as const;

/**
 * ARIA/form states (#368): `:checked` / `[aria-checked="true"]`, `:invalid` /
 * `[aria-invalid="true"]`, `[aria-expanded="true"]`, `[aria-selected="true"]`.
 * Forced like the interaction states (overlay-side rule copies, never the app's
 * own attributes), and only offered for an element that can take the state and
 * whose styles (its own rules, or rules where it is the ancestor) use it: the
 * overlay lists them in `inspa:computed-style`'s `states`.
 */
export const ARIA_STATES = ["checked", "invalid", "expanded", "selected"] as const;
export const AriaStateSchema = z.enum(ARIA_STATES);
export type AriaState = z.infer<typeof AriaStateSchema>;

/** Every state the overlay can force on the selection (#265, #368). */
export const FORCED_STATES = [...INTERACTION_STATES, ...ARIA_STATES] as const;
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
 */
export const ForceStateMessageSchema = z.object({
  type: z.literal("inspa:force-state"),
  version: VersionSchema,
  state: ForcedStateSchema.nullable(),
});
export type ForceStateMessage = z.infer<typeof ForceStateMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `UiToOverlayMessage` from these (it sends nothing to the UI). */
export const StatesToOverlayMessageSchema = ForceStateMessageSchema;
export type StatesToOverlayMessage = z.infer<typeof StatesToOverlayMessageSchema>;
