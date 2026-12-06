/**
 * The composer's rect (master doc › E10 Composer, CM-1; E11 RN-1): the runs pill sits 8 px above the composer's
 * top-left corner, so the composer publishes where it is. Coordinates are the editor host's (the composer's offset
 * parent), in CSS pixels. Null while the composer isn't mounted (chrome hidden, or a viewer).
 */
import { useSyncExternalStore } from "react";

export interface ComposerRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

let rect: ComposerRect | null = null;
const listeners = new Set<() => void>();

const same = (a: ComposerRect | null, b: ComposerRect | null) =>
  a === b || (!!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height);

/** Written by the composer; everyone else reads. */
export function setComposerRect(next: ComposerRect | null): void {
  if (same(rect, next)) return;
  rect = next;
  listeners.forEach((l) => l());
}

export function composerRect(): ComposerRect | null {
  return rect;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** The composer capsule's rect, live: RN-1 anchors to `{ left, top - 8 }`. */
export function useComposerAnchor(): ComposerRect | null {
  return useSyncExternalStore(subscribe, composerRect, composerRect);
}

/** Where the runs column ends: 8 px above the capsule's top-left corner (RN-1); the column grows upward from there. */
export function runsAnchor(r: ComposerRect): { left: number; top: number } {
  return { left: r.left, top: r.top - 8 };
}
