/** Inspa overlay protocol: theme detection and forcing. Re-exported by `../protocol.ts`; see its header for the rules. */

import { PROTOCOL_VERSION } from "./core.js";

/** Attributes on `<html>`/`<body>` that switch an app's theme (#289). */
export const THEME_ATTRIBUTES = ["data-theme", "data-color-mode", "data-bs-theme"] as const;

/** Where a theme attribute or class goes (#289). */
export type ThemeTarget = "html" | "body";

/** One way the app switches themes (#289), with the values its stylesheets use. */
export type ThemeMechanism =
  | { kind: "media"; values: string[] }
  | { kind: "attribute"; name: string; target: ThemeTarget; values: string[] }
  | { kind: "class"; target: ThemeTarget; values: string[] };

/** App → UI (#289): how the app themes itself, and what's forced. */
export interface ThemesMessage {
  type: "inspa:themes";
  version: typeof PROTOCOL_VERSION;
  mechanisms: ThemeMechanism[];
  /** Themes to offer, `light` first; empty when the app has no theme mechanism. */
  themes: string[];
  /** The theme the overlay is forcing, or null (the system theme). */
  forced: string | null;
  /**
   * The theme the page shows (the forced one, else the app's own: its theme attribute/class, else the scheme its
   * media rules see); null when it has no theme mechanism. Older overlays leave it out.
   */
  current?: string | null;
  /** Each custom property's value as currently rendered (`--color-surface` → `#16181d`). */
  properties: Record<string, string>;
}

/** UI → app (#289): force a theme in the canvas (one of `inspa:themes`' list), or `null` for the system theme. */
export interface ForceThemeMessage {
  type: "inspa:force-theme";
  version: typeof PROTOCOL_VERSION;
  theme: string | null;
}

/** This file's messages by direction: ../protocol.ts builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export type ThemesToUiMessage = ThemesMessage;
export type ThemesToOverlayMessage = ForceThemeMessage;
