/**
 * Edited data on a frame (DA-7; master doc › Architecture 3 · Data without a backend): what the app's own writes
 * (POST, PUT, PATCH, DELETE) did to the frame's in-memory copy of the fixtures, as the overlay's `inspa:data-dirty`
 * reports it. The host feeds `setFrameDirty` and the chip (DataEditChip.tsx) shows it; a page load starts over
 * (`clearFrameDirty`, on `inspa:ready`). Slow (1.5 s on every request) is per frame and lives here only, for the editor
 * session: nothing is saved. The pure parts, the chip's words and the state-name check, have tests.
 */
import { useSyncExternalStore } from "react";

export interface DirtyFile {
  key: string;
  body: unknown;
}
export interface FrameDirty {
  count: number;
  files: readonly DirtyFile[];
}

const NONE: FrameDirty = { count: 0, files: [] };
const dirty = new Map<string, FrameDirty>();
const slow = new Set<string>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The page's edits so far (the overlay sends the whole picture each time); `count` 0 is "nothing edited". */
export function setFrameDirty(frameId: string, count: number, files: readonly DirtyFile[]): void {
  if (count <= 0) return clearFrameDirty(frameId);
  dirty.set(frameId, { count, files });
  emit();
}

/** A page load, or a Reset: nothing is edited. */
export function clearFrameDirty(frameId: string): void {
  if (dirty.delete(frameId)) emit();
}

export const getFrameDirty = (frameId: string): FrameDirty => dirty.get(frameId) ?? NONE;
export const useFrameDirty = (frameId: string): FrameDirty => useSyncExternalStore(subscribe, () => dirty.get(frameId) ?? NONE);

export function setFrameSlow(frameId: string, on: boolean): void {
  if (slow.has(frameId) === on) return;
  if (on) slow.add(frameId);
  else slow.delete(frameId);
  emit();
}
export const useFrameSlow = (frameId: string): boolean => useSyncExternalStore(subscribe, () => slow.has(frameId));

/** What the chip says: null when nothing is edited and Slow is off. */
export function editChipText(d: FrameDirty, isSlow: boolean): { label: string; count: number | null } | null {
  if (d.count > 0) return { label: "Edited data", count: d.count };
  return isSlow ? { label: "Slow data", count: null } : null;
}

/** The "Save as state" name check: a lower-case word with dashes, not one inspa already uses; else what is wrong, in plain words. */
export function checkStateName(name: string, existing: readonly string[]): string | null {
  const n = name.trim();
  if (!n) return "Give the state a name.";
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(n)) return "Use lower-case letters, numbers and dashes, like big-customer.";
  if (["data", "empty", "error", "loading", "signed-out", ...existing].includes(n)) return `There is already a state called ${n}.`;
  return null;
}
