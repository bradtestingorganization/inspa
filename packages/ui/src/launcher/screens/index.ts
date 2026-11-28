/**
 * The launcher's screens (#1465): the parts of the launcher that are there before a project is chosen
 * (open a folder, recent projects, sign-in, the account, ...).
 *
 * ## Adding a screen
 * Add ONE folder here: `screens/<name>/index.tsx` exporting `screen`, with its own `<name>.css` next to it
 * (imported by that index.tsx). Nothing is registered anywhere: the folder is read at build time.
 *
 *     // screens/recents/index.tsx
 *     import "./recents.css";
 *     import type { LauncherScreen } from "../index.js";
 *     export const screen: LauncherScreen = { id: "recents", title: "Recent projects", order: 20, Component: Recents };
 *
 * `slot: "home"` (the default) is a section of the home column, in `order`; `title` becomes its heading.
 * `slot: "header"` is a small control at the right of the top bar (the account). A screen reads the
 * launcher through `useLauncher()` (../context.ts): `api`, `open(path)`, `opening`, `failure`.
 */
import type { ComponentType } from "react";
import { collect, type Registered } from "../registry.js";

export interface LauncherScreen extends Registered {
  /** Where it is drawn. Default "home". */
  slot?: "home" | "header";
  /** The section's heading and accessible name. A home screen without one draws its own. */
  title?: string;
  Component: ComponentType;
}

/** Every screen in this folder, in order. */
export const screens: LauncherScreen[] = collect<LauncherScreen>(import.meta.glob("./*/index.tsx", { eager: true }), "screen");
