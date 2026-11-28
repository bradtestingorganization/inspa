/**
 * The launcher's set-up steps (#1465): what a project may need between "open this folder" and its editor
 * (install, env values, the dev server, ...).
 *
 * ## Adding a step
 * Add ONE module to this folder that exports `step`: `steps/<name>.tsx`, or `steps/<name>/index.tsx` when it
 * brings a stylesheet or helpers. Nothing is registered anywhere: the folder is read at build time.
 *
 *     // steps/install.tsx
 *     import type { LauncherStep } from "./index.js";
 *     export const step: LauncherStep = {
 *       id: "install",
 *       title: "Installing what this project needs",
 *       order: 10,
 *       needed: (path, api) => api.post<{ needed: boolean }>("/api/launcher/install/check", { path }).then((r) => r.needed),
 *       Component: ({ path, onDone }) => ...,
 *     };
 *
 * The shell runs the steps in `order`, one at a time. A step with `needed` is asked first and skipped without
 * being drawn when it answers false (or throws: opening the project then reports what is wrong). A step that is
 * shown stays until it calls `onDone()`. After the last step the shell starts the project and goes to its editor.
 * The order of the whole flow is ../open-project.ts (#1484).
 *
 * While it is on screen a step may tell the shell how it is doing with `report("needs-you" | "failed" | "running")`:
 * the list of steps above it shows that. And what it started and must stop when it is left (Cancel) it hands to
 * `useLauncher().settle(promise)` from its unmount cleanup: the home comes back once that has finished.
 */
import type { ComponentType } from "react";
import type { LauncherApi } from "../api.js";
import type { StepReport } from "../open-project.js";
import { collect, type Registered } from "../registry.js";

export interface LauncherStepProps {
  /** The project folder being set up. */
  path: string;
  /** Call once the step is finished or skipped by the person: the shell moves on. */
  onDone(): void;
  /**
   * Optional: say how the step is doing while it is on screen (#1484). `needs-you`: it waits for the person.
   * `failed`: it could not do its work (the step shows why, and its own way to try again). `running`: at work
   * again. A step that never calls it is shown as running. The shell always passes it.
   */
  report?(state: StepReport): void;
}

export interface LauncherStep extends Registered {
  /** The step's heading, in plain words. */
  title: string;
  /** Does this project need the step? Absent means always. */
  needed?(path: string, api: LauncherApi): boolean | Promise<boolean>;
  Component: ComponentType<LauncherStepProps>;
}

/** Every step in this folder, in order. */
export const steps: LauncherStep[] = collect<LauncherStep>(import.meta.glob(["./*.tsx", "./*/index.tsx", "!./**/*.test.tsx"], { eager: true }), "step");
