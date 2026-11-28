/** Inspa overlay protocol: forced interaction and ARIA states. Re-exported by `../protocol.ts`; see its header for the rules. */

import { PROTOCOL_VERSION } from "./core.js";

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
export type AriaState = (typeof ARIA_STATES)[number];

/** Every state the overlay can force on the selection (#265, #368). */
export const FORCED_STATES = [...INTERACTION_STATES, ...ARIA_STATES] as const;
export type ForcedState = (typeof FORCED_STATES)[number];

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

/** One stylesheet rule that styles a forced state (#265). */
export interface StateRule {
  /** The rule's own selector (one of its comma-separated parts), e.g. `.btn--primary:hover`. */
  selector: string;
  /** Root-relative file of the stylesheet (`src/components/Button.css`), when the dev server says. */
  file?: string;
  /**
   * True when the element is the rule's ancestor, not its subject (#368): `.card:hover .title`
   * for a selected `.card`. It shows the state's effect inside; a change to the element's own
   * style never goes into it.
   */
  inside?: true;
}

/**
 * UI → app (#265): force an interaction state on the selected element(s), or
 * `null` to restore normal rendering. Answered with `inspa:computed-style`.
 */
export interface ForceStateMessage {
  type: "inspa:force-state";
  version: typeof PROTOCOL_VERSION;
  state: ForcedState | null;
}

/** This file's messages by direction: ../protocol.ts builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export type StatesToOverlayMessage = ForceStateMessage;
