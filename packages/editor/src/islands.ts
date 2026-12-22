/** What the two top bars say, free of the DOM so it is tested without a page (islands.test.ts). */
import { MAX_AVATARS, type AppState } from "./session.js";

export type FileKind = "repo" | "draft";

/** Send to dev's reason when nothing is ready (it is in its tooltip and its accessible description). */
export const NOTHING_TO_SEND = "Nothing to send yet: make a change first";

export type SendModel = { enabled: false; reason: string } | { enabled: true; count: number } | { action: "make-real" };

export interface ShareIslandModel<P> {
  send: SendModel;
  /** At most three avatars; the rest fold into "+n". */
  avatars: P[];
  more: number;
  moreLabel: string | null;
}

export function shareIslandModel<P = unknown>({ file, ready, people = [] }: { file: FileKind; ready: number; people?: readonly P[] }): ShareIslandModel<P> {
  const avatars = people.slice(0, MAX_AVATARS);
  const more = people.length - avatars.length;
  const send: SendModel =
    file === "draft" ? { action: "make-real" } : ready > 0 ? { enabled: true, count: ready } : { enabled: false, reason: NOTHING_TO_SEND };
  return { send, avatars, more, moreLabel: more > 0 ? `+${more}` : null };
}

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
