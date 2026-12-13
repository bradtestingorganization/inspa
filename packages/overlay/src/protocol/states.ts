/**
 * Inspa overlay protocol: forced interaction and ARIA states. Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/states.ts) and their types
 * are re-exported here, and the constants the schemas are built from come from the zod-free
 * `@inspa/protocol/overlay/constants` (#51). This file keeps what the overlay runs: its own constants and the helpers.
 */

import { ARIA_STATES, FORCED_STATES, INTERACTION_STATES } from "@inspa/protocol/overlay/constants";
import type { AriaState, ForcedState } from "@inspa/protocol";

export type {
  AriaState,
  ForceStateMessage,
  ForcedState,
  MotionReplayMessage,
  StateRule,
  StatesToOverlayMessage,
} from "@inspa/protocol";

export { ARIA_STATES, FORCED_STATES, INTERACTION_STATES };

/** True for the ARIA/form states (#368), which the overlay offers per element. */
export function isAriaState(state: unknown): state is AriaState {
  return (ARIA_STATES as readonly unknown[]).includes(state);
}

/** How CSS writes a state: `:hover`, `:checked`, `[aria-expanded="true"]` (#265, #368). */
export function stateCss(state: ForcedState): string {
  if (state === "expanded" || state === "selected") return `[aria-${state}="true"]`;
  return `:${state}`;
}

/** Attribute the overlay sets on an element to force a state (#265): `data-inspa-force="hover"`. */
export const FORCE_ATTRIBUTE = "data-inspa-force";

/** Tags that can really be disabled; the disabled state is only offered for these (#265). */
export const DISABLEABLE_TAGS = ["button", "input", "select", "textarea", "fieldset", "optgroup", "option"] as const;

/**
 * True when `state` can be forced on an element with this tag. The ARIA/form
 * states (#368) depend on more than the tag (type, role), so they are always
 * true here: the overlay decides (`states` in `inspa:computed-style`).
 */
export function supportsState(tag: string, state: ForcedState): boolean {
  return state !== "disabled" || (DISABLEABLE_TAGS as readonly string[]).includes(tag.toLowerCase());
}
