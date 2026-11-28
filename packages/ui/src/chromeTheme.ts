/**
 * The chrome theme (Ink v8, ui-revamp §12.8): System, Light or Dark for Inspa's own UI, from the main menu. It is
 * `<html data-theme>` (theme-force.css, made from tokens.css) and a per-browser preference: the app on the canvas
 * keeps its own theme. Storage can be missing or blocked; then the choice lasts until the page reloads.
 */
export type ChromeTheme = "system" | "light" | "dark";
export const CHROME_THEMES: readonly ChromeTheme[] = ["system", "light", "dark"];
const KEY = "inspa:chrome-theme";

export function readChromeTheme(): ChromeTheme {
  try {
    const v = globalThis.localStorage?.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

/** Show `theme` now and remember it. */
export function applyChromeTheme(theme: ChromeTheme, doc: Document | undefined = globalThis.document): void {
  const el = doc?.documentElement;
  if (el) {
    if (theme === "system") el.removeAttribute("data-theme");
    else el.setAttribute("data-theme", theme);
  }
  try {
    if (theme === "system") globalThis.localStorage?.removeItem(KEY);
    else globalThis.localStorage?.setItem(KEY, theme);
  } catch {
    /* storage blocked: the theme holds for this page */
  }
}
