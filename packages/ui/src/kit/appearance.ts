/**
 * Appearance, per viewer: the editor's theme (#218) and the canvas tone (#216), both on the editor's own `<html>`.
 *
 * Theme (master doc > DS-Dark > Rules > 'System by default'): System, Light or Dark. Light and Dark set
 * `<html data-theme>`, which theme-force.css (made from tokens.css) pins whatever the OS says; System clears it, so
 * tokens.css's `prefers-color-scheme` block follows the OS live, with no reload. Under System a `matchMedia` listener
 * tells `onThemeChange` subscribers (an `<img>` that needs the on-dark brand file, say) when the OS flips.
 * The user's app is never recoloured (DS-Dark > Rules): only the document passed in, the editor's, is touched.
 *
 * Canvas tone: the ground behind the app frames. Warm is the master doc's --canvas; neutral is a grey of the same
 * lightness (tokens.css, `<html data-canvas="neutral">`), for designers judging colour. Only the ground changes.
 *
 * Both choices live in localStorage; when storage is missing or blocked they last until the page reloads. Call
 * `applyStoredAppearance()` at boot, before first paint, so neither flashes.
 */
export type CanvasTone = "warm" | "neutral";
export const CANVAS_TONES: readonly CanvasTone[] = ["warm", "neutral"];

const KEY = "inspa:canvas-tone";
const ATTR = "data-canvas";

/** The tone chosen on this page, which wins over storage (storage may have refused it). */
let chosen: CanvasTone | undefined;

function readStored(): CanvasTone {
  try {
    return globalThis.localStorage?.getItem(KEY) === "neutral" ? "neutral" : "warm";
  } catch {
    return "warm";
  }
}

function show(tone: CanvasTone, doc: Document | undefined): void {
  const el = doc?.documentElement;
  if (!el) return;
  if (tone === "neutral") el.setAttribute(ATTR, "neutral");
  else el.removeAttribute(ATTR);
}

/** The viewer's canvas tone: warm unless they picked neutral. */
export function getCanvasTone(): CanvasTone {
  return chosen ?? readStored();
}

/** Show `tone` behind the frames now and remember it for this viewer. */
export function setCanvasTone(tone: CanvasTone, doc: Document | undefined = globalThis.document): void {
  chosen = tone === "neutral" ? "neutral" : "warm";
  show(chosen, doc);
  try {
    if (chosen === "neutral") globalThis.localStorage?.setItem(KEY, chosen);
    else globalThis.localStorage?.removeItem(KEY);
  } catch {
    /* storage blocked: the tone holds for this page */
  }
}

/* ---------------------------------------------------------------- theme (#218) */

export type Theme = "system" | "light" | "dark";
export const THEMES: readonly Theme[] = ["system", "light", "dark"];
/** What the editor shows: the pinned theme, or the OS's under System. */
export type ResolvedTheme = "light" | "dark";

/** The key chromeTheme.ts already writes, so a choice made before the kit took this over still holds. */
const THEME_KEY = "inspa:chrome-theme";
const THEME_ATTR = "data-theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";

/** The theme chosen on this page, which wins over storage (storage may have refused it). */
let chosenTheme: Theme | undefined;
/** The OS query we listen to, only while the theme is System. */
let osQuery: MediaQueryList | undefined;
const listeners = new Set<(theme: ResolvedTheme) => void>();

function asTheme(v: unknown): Theme {
  return v === "light" || v === "dark" ? v : "system";
}

function readStoredTheme(): Theme {
  try {
    return asTheme(globalThis.localStorage?.getItem(THEME_KEY));
  } catch {
    return "system";
  }
}

function osIsDark(): boolean {
  try {
    return globalThis.matchMedia?.(DARK_QUERY).matches === true;
  } catch {
    return false;
  }
}

function notify(theme: ResolvedTheme): void {
  for (const fn of [...listeners]) fn(theme);
}

function onOsChange(): void {
  if (getTheme() === "system") notify(getResolvedTheme());
}

function followOs(on: boolean): void {
  if (on && !osQuery) {
    try {
      osQuery = globalThis.matchMedia?.(DARK_QUERY);
      osQuery?.addEventListener?.("change", onOsChange);
    } catch {
      osQuery = undefined;
    }
  } else if (!on && osQuery) {
    osQuery.removeEventListener?.("change", onOsChange);
    osQuery = undefined;
  }
}

function showTheme(theme: Theme, doc: Document | undefined): void {
  const el = doc?.documentElement;
  if (el) {
    if (theme === "system") el.removeAttribute(THEME_ATTR);
    else el.setAttribute(THEME_ATTR, theme);
  }
  followOs(theme === "system");
}

/** The viewer's theme: System unless they picked Light or Dark. */
export function getTheme(): Theme {
  return chosenTheme ?? readStoredTheme();
}

/** The theme on screen now: the pinned one, or the OS's under System. */
export function getResolvedTheme(): ResolvedTheme {
  const theme = getTheme();
  if (theme !== "system") return theme;
  return osIsDark() ? "dark" : "light";
}

/** Show `theme` on the editor now, with no reload, and remember it for this viewer. */
export function setTheme(theme: Theme, doc: Document | undefined = globalThis.document): void {
  const before = getResolvedTheme();
  chosenTheme = asTheme(theme);
  showTheme(chosenTheme, doc);
  try {
    if (chosenTheme === "system") globalThis.localStorage?.removeItem(THEME_KEY);
    else globalThis.localStorage?.setItem(THEME_KEY, chosenTheme);
  } catch {
    /* storage blocked: the theme holds for this page */
  }
  const after = getResolvedTheme();
  if (after !== before) notify(after);
}

/** Calls `fn` with the resolved theme whenever it changes: a pick, or the OS flipping under System. Returns unsubscribe. */
export function onThemeChange(fn: (theme: ResolvedTheme) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/* ---------------------------------------------------------------- boot */

/**
 * Put the stored appearance, theme and canvas tone, on `<html>`. Boot calls this before first paint, so a pinned
 * theme never flashes the other one. Returns the canvas tone it applied.
 */
export function applyStoredAppearance(doc: Document | undefined = globalThis.document): CanvasTone {
  showTheme(getTheme(), doc);
  const tone = getCanvasTone();
  show(tone, doc);
  return tone;
}
