/**
 * The theme an app shows by itself (its overlay's `inspa:themes` `current`, from a live frame on the System theme),
 * remembered per app in this browser. A System screen's screenshot is taken in it: an app that keeps its own theme
 * (a toggle saved in its localStorage) looks the same in its shot as in its live frame, so focusing a screen (shot,
 * then the live frame) never flips it between light and dark. The headless shooter has its own storage, and the
 * viewer's colour scheme alone can't tell what such an app shows.
 */
const KEY = "inspa:app-theme:";
const NAME = /^[A-Za-z0-9_-]{1,64}$/;

export function readAppTheme(appUrl: string | null | undefined): string | null {
  if (!appUrl) return null;
  try {
    const v = globalThis.localStorage?.getItem(KEY + appUrl) ?? null;
    return v && NAME.test(v) ? v : null;
  } catch {
    return null;
  }
}

export function saveAppTheme(appUrl: string | null | undefined, theme: string): void {
  if (!appUrl || !NAME.test(theme)) return;
  try {
    globalThis.localStorage?.setItem(KEY + appUrl, theme);
  } catch {
    /* storage blocked: it holds for this page */
  }
}

/** The theme a screen's screenshot is taken in: its own forced theme, else the one its app shows by itself. */
export function shotTheme(screenTheme: string | null | undefined, appTheme: string | null): string | null {
  return screenTheme || appTheme || null;
}
