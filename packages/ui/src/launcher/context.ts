/**
 * What a launcher screen or set-up step can reach (#1465): `useLauncher()`.
 * The shell (Launcher.tsx) provides it; see the Launcher UI docs page.
 */
import { createContext, useContext } from "react";
import type { LauncherApi } from "./api.js";

/** The last project that failed to open, and why, in plain words. */
export interface LauncherFailure {
  path: string;
  message: string;
  /**
   * #1423: the folder opens only on the address its app runs on (Inspa can't tell what kind of app is in it, or
   * that address did not open). The shell then asks for the address under the message.
   */
  askUrl?: boolean;
  /** The address that was tried, when there was one. */
  url?: string;
}

export interface LauncherContextValue {
  /** The launcher server's routes. */
  api: LauncherApi;
  /**
   * Open a project folder: run the set-up steps it needs, start its session, go to the editor.
   * Never throws: a failure lands in `failure` and the launcher returns to its home.
   * `app` is sent with the open call: the app of a workspace that was chosen (#1608, steps/choose-app).
   */
  /** `build` (Ink v8, Start from zero): the editor asks the agent for a first screen from it once the project is open. */
  /** `drafts` (#1195, From a prompt): the editor starts the first drafts run from it by itself once the project is open. */
  open(path: string, opts?: { url?: string; app?: string; build?: string; drafts?: string }): void;
  /** The folder being opened right now, else null. */
  opening: string | null;
  /** Why the last open failed; null once another open starts. The shell shows it above the home screens. */
  failure: LauncherFailure | null;
  /** Stop opening and return to the home. */
  cancel(): void;
  /**
   * For a set-up step that is being left (#1484): `work` stops what the step started (a dev server, an install).
   * Until it has finished (a few seconds at most) `stopping` is true and another open waits, so nothing is
   * started on top of something that is on its way out. A failure of `work` is ignored.
   */
  settle(work: Promise<unknown>): void;
  /** True on the home while what a cancelled open started is still being stopped: a list of what runs waits for it. */
  stopping: boolean;
  /** The desktop app's folder dialog: resolves with the chosen folder, or null when dismissed. Null in a browser. */
  pickFolder: (() => Promise<string | null>) | null;
}

export const LauncherContext = createContext<LauncherContextValue | null>(null);

export function useLauncher(): LauncherContextValue {
  const value = useContext(LauncherContext);
  if (!value) throw new Error("useLauncher() needs the <Launcher> shell above it");
  return value;
}

/** The id of the element that shows `failure`, for a field's `aria-describedby`. */
export const FAILURE_ID = "ipl-failure";
