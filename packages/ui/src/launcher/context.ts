/** What a set-up step can reach: `useLauncher()`. The shell (Launcher.tsx) provides it. */
import { createContext, useContext } from "react";
import type { LauncherApi } from "./api.js";

export interface LauncherContextValue {
  /** The launcher server's routes. */
  api: LauncherApi;
  /**
   * Open the project in `path`: run the set-up steps it needs, start its session, go to its canvas. A step that asks
   * for it starts the open again, for the same design and page. Never throws: a failure is shown with the ways forward.
   * `url`: an app that already runs. `app`: the app of a workspace that was chosen (steps/choose-app).
   * `settings`: the app stopped for want of settings, so ask for them (steps/env) before it starts again.
   */
  open(path: string, opts?: { url?: string; app?: string; settings?: boolean }): void;
  /**
   * For a set-up step that is being left (#1484): `work` stops what the step started (a dev server, an install).
   * Until it has finished (a few seconds at most) another open waits, so nothing is started on top of something
   * that is on its way out. A failure of `work` is ignored.
   */
  settle(work: Promise<unknown>): void;
}

export const LauncherContext = createContext<LauncherContextValue | null>(null);

export function useLauncher(): LauncherContextValue {
  const value = useContext(LauncherContext);
  if (!value) throw new Error("useLauncher() needs the <Launcher> shell above it");
  return value;
}

/** The folder's own name: the last part of its path. */
export const folderName = (path: string): string =>
  path
    .split(/[\\/]+/)
    .filter(Boolean)
    .pop() ?? path;
