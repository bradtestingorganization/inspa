/**
 * Slow data on a frame (DA-7): 1.5 s on every request this frame makes, per frame, for this editor session: nothing
 * is saved. The edited-data side of this module (DataEditChip) is gone with the data-gap chips.
 */
import { useSyncExternalStore } from "react";

const slow = new Set<string>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function setFrameSlow(frameId: string, on: boolean): void {
  if (slow.has(frameId) === on) return;
  if (on) slow.add(frameId);
  else slow.delete(frameId);
  emit();
}
export const useFrameSlow = (frameId: string): boolean => useSyncExternalStore(subscribe, () => slow.has(frameId));
