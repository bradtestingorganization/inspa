/** What the top bar says, free of the DOM so it is tested without a page (islands.test.ts). */
import type { AppState } from "./session.js";

/**
 * The app status chip's kind (its data-status): running, starting, stopped (the chip becomes a button that shows why),
 * or disconnected (inspa itself is gone, #1432).
 */
export type StatusKind = "running" | "starting" | "stopped" | "disconnected";

export function statusKind(state: AppState): StatusKind {
  if (state === "running" || state === "reloading" || state === "preview") return "running";
  if (state === "starting") return "starting";
  if (state === "disconnected") return "disconnected";
  return "stopped";
}
