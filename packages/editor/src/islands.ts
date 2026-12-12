/**
 * What the two top islands hold for the open file (master doc › Canvas screens › V3-05 Islands, #1089 P1), free of
 * the DOM so it is tested without a page (islands.test.ts, T-ISL-01 and T-ISL-02).
 *
 * - The project island (left): the mark, the project, the app status (repo files only; a draft has no app, so it
 *   shows the Draft chip instead), the branch chip (a repo file with "I ship code" on) and History, whose count hides at
 *   zero (a bare "0" looks broken, not empty).
 * - The share island (right): zoom, people (three avatars, then +n), Share and Send to dev, which says why it can't
 *   act yet; a draft file has Make it real instead.
 */
import { MAX_AVATARS, type AppState } from "./session.js";

export type FileKind = "repo" | "draft";

export interface ProjectIslandModel {
  mark: true;
  project: true;
  /** The app status chip: a repo file only. */
  appStatus: boolean;
  /** The Draft chip: a draft file only. */
  draftChip: boolean;
  /** The branch chip: a repo file with "I ship code" on. */
  branch: boolean;
  /** History's count; with none, the button shows the clock only. */
  history: { count: number; showCount: boolean };
}

export function projectIslandModel({ file, shipCode = false, history = 0 }: { file: FileKind; shipCode?: boolean; history?: number }): ProjectIslandModel {
  const count = Math.max(0, history);
  return {
    mark: true,
    project: true,
    appStatus: file === "repo",
    draftChip: file === "draft",
    branch: file === "repo" && shipCode,
    history: { count, showCount: count > 0 },
  };
}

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
