/**
 * The depth switch's memory (master doc › E07 Islands, SH-15): Simple or Pro is per person and remembered per
 * project, so it lives in this browser, keyed by the project's name. Storage can be missing or throw (a private
 * window, blocked site data): then the depth is simply not remembered.
 */
import type { Depth } from "./session.js";

const KEY = "inspa.editor.depth:";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The depth remembered for `project`, or null when none is. */
export function readDepth(project: string | null, store: Storage | null = storage()): Depth | null {
  if (!project || !store) return null;
  try {
    const v = store.getItem(KEY + project);
    return v === "simple" || v === "pro" ? v : null;
  } catch {
    return null;
  }
}

export function writeDepth(project: string | null, depth: Depth, store: Storage | null = storage()): void {
  if (!project || !store) return;
  try {
    store.setItem(KEY + project, depth);
  } catch {
    // Not remembered; the switch still works for this window.
  }
}
