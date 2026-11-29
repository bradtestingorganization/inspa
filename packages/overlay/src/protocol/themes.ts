/**
 * Inspa overlay protocol: theme detection and forcing. Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/themes.ts) and their types
 * are re-exported here. This file keeps what the overlay runs: the constants and the helpers.
 */

export type {
  ForceThemeMessage,
  ThemeMechanism,
  ThemeTarget,
  ThemesMessage,
  ThemesToOverlayMessage,
  ThemesToUiMessage,
} from "@inspa/protocol";

/** Attributes on `<html>`/`<body>` that switch an app's theme (#289). */
export const THEME_ATTRIBUTES = ["data-theme", "data-color-mode", "data-bs-theme"] as const;
