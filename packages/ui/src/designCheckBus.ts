/**
 * The way from a Changes row to the screen's design check (#1495).
 *
 * A change's row lists what that change introduced, as the guardrail stored it when the edit ran.
 * Fixing is the screen check's job (#1376): it knows what is on the page now and writes a token on
 * the element it is on. `useDesignCheck` (DesignCheck.tsx) publishes itself here, and the row's
 * **Show on page** opens it: the chip's popover when the frame header has one, with every value
 * outlined on the page. The row itself never rewrites code.
 *
 * One screen check exists at a time (the canvas has one). Null: no app frame is showing.
 */
import { useSyncExternalStore } from "react";

export interface LiveCheck {
  /** Outline the screen's off-system values on the page, each with its tag (the check's own preview and fix). */
  show: () => void;
}

let live: LiveCheck | null = null;
const listeners = new Set<() => void>();

/** Called by the screen check when it starts; null when it goes away. */
export function publishLiveCheck(next: LiveCheck | null): void {
  if (next === live) return;
  live = next;
  for (const l of [...listeners]) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const snapshot = () => live;

/** The screen check now, outside React (a click handler). */
export const currentLiveCheck = (): LiveCheck | null => live;

/** The screen check, when there is one. */
export function useLiveCheck(): LiveCheck | null {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** The frame header's check chip (`Menu` with `testId="check-menu"` in Workspace.tsx). */
const CHIP = '[data-testid="check-menu"]';

/**
 * Open the screen's check as the designer would: press the check chip, which opens its popover and
 * draws the values on the page. Without a chip (or with it open already) the check is told to draw.
 */
export function showScreenCheck(check: LiveCheck): void {
  const chip = typeof document === "undefined" ? null : document.querySelector<HTMLButtonElement>(CHIP);
  if (chip && !chip.disabled && chip.getAttribute("aria-expanded") !== "true") chip.click();
  else check.show();
}
