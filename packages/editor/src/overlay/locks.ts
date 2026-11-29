/**
 * OV-11, the lock mark (master doc › E06 Overlay: "Lock from agents (L). Agents can never lease it. You can still
 * edit it. Shown on hover and selection"): the pure parts. Which elements are locked comes from the host's list
 * (`OverlayCommands.locks`, `/api/controls`); core refuses an agent edit on a locked element, so nothing here
 * enforces it.
 */
import type { ElementRef } from "./selection.js";

/** The key a lock is kept under when the host gives none: `src/a.tsx:12:5` → `src/a.tsx:12`. */
export function defaultLockKey(src: string): string {
  const m = /^(.+?):(\d+)(?::\d+)?$/.exec(src.trim());
  return m ? `${m[1]}:${Number(m[2])}` : src;
}

/** Whether the element written at `src` is locked from agents. */
export function isLocked(locks: readonly string[], src: string, keyOf: (src: string) => string = defaultLockKey): boolean {
  return locks.length > 0 && locks.includes(keyOf(src));
}

/** The grey chip's label: "PageHeader · locked". */
export function lockChip(name: string): string {
  return `${name} · locked`;
}

/** What the polite live region says when L changes a lock. */
export function lockAnnounce(name: string, locked: boolean): string {
  return locked ? `${name} locked from agents` : `${name} unlocked for agents`;
}

/**
 * What one key press does: L (no modifier, not while composing or repeating, not already handled) with a selection
 * toggles its lock. Every selected element takes the primary's new state, so a mixed selection ends all locked or all
 * unlocked; `srcs` lists only the ones that change.
 */
export function lockKey(
  e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "defaultPrevented" | "isComposing" | "repeat">,
  selection: readonly ElementRef[],
  interact: boolean,
  locks: readonly string[],
  keyOf?: (src: string) => string,
): { srcs: string[]; locked: boolean } | null {
  if (e.defaultPrevented || e.isComposing || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null;
  if (e.key !== "l" && e.key !== "L") return null;
  if (interact || !selection.length) return null;
  const locked = !isLocked(locks, selection[0]!.src, keyOf);
  const srcs = [...new Set(selection.map((s) => s.src))].filter((src) => isLocked(locks, src, keyOf) !== locked);
  return { srcs, locked };
}
