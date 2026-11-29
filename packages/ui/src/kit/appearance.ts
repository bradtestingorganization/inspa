/**
 * Appearance, per viewer (#596, master doc > E14 System > SY-4 "Two themes"; Decisions > Themes, 29 Nov; DS-Dark >
 * Rules > 'System by default'): the editor's theme, on the editor's own `<html>`. Three choices, two themes:
 *
 *   System   no attribute: tokens.css's `prefers-color-scheme` block follows the OS live (Light or Dark)
 *   Light    `data-theme="light"`: Neutral light, the default look (true greys, @inspa/kit/tokens.css's :root)
 *   Dark     `data-theme="dark"`, DS-Dark's tokens
 *
 * Warm light is dropped from the editor: the warm palette is the brand's (website, docs), never a choice here.
 * `data-theme` is pinned by theme-force.css (made from tokens.css) whatever the OS says. Under System a `matchMedia`
 * listener tells subscribers when the OS flips. The user's app is never recoloured (DS-Dark > Rules): only the
 * document passed in, the editor's, is touched.
 *
 * Storage: one key, `inspa:chrome-theme`: "light" is Light, "dark" Dark, nothing System. Every older value migrates
 * (`applyStoredAppearance()` rewrites the key, before first paint, as public/appearance-boot.js does in <head>):
 *   "light" (#218's light, then #463's Warm light), "neutral" (#463's Neutral light), "warm", "warm-light",
 *   "neutral-light"                                      -> Light
 *   the old canvas tone (#216, `inspa:canvas-tone`) "neutral" with no theme pinned -> Light; under Dark -> Dark
 *   anything else, or nothing                           -> System
 * The tone key is dropped and `data-canvas` (the old neutral attribute) is removed from <html>: no stylesheet reads it.
 * When storage is missing or blocked the choice lasts until the page reloads.
 *
 * The canvas tone API (getCanvasTone / setCanvasTone) stays only as an alias that does nothing new, until the editor
 * lane drops CanvasToneControl.tsx (#312): there is one light theme, so the tone is always "neutral".
 */

/* ---------------------------------------------------------------- the three choices (#596) */

export type Appearance = "system" | "light" | "dark";
export const APPEARANCES: readonly Appearance[] = ["system", "light", "dark"];
/** What Settings > Appearance calls each choice (E14 SY-4). */
export const APPEARANCE_LABELS: Readonly<Record<Appearance, string>> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};
/** What the editor shows: the pinned theme, or the OS's under System. */
export type ResolvedAppearance = Exclude<Appearance, "system">;

const KEY = "inspa:chrome-theme";
/** The canvas tone's key (#216), read once to migrate it. */
const LEGACY_TONE_KEY = "inspa:canvas-tone";
const THEME_ATTR = "data-theme";
/** The old neutral attribute (#216, #463): removed at boot, never written. */
const LEGACY_CANVAS_ATTR = "data-canvas";
const DARK_QUERY = "(prefers-color-scheme: dark)";
/** Every stored value that once meant a light theme. */
const LIGHTS: ReadonlySet<string> = new Set(["light", "neutral", "warm", "warm-light", "neutral-light"]);

/** The stored value for each choice; System stores nothing. */
const STORED: Readonly<Record<Appearance, string | null>> = { system: null, light: "light", dark: "dark" };

/** The choice made on this page, which wins over storage (storage may have refused it). */
let chosen: Appearance | undefined;
/** The OS query we listen to, only while the choice is System. */
let osQuery: MediaQueryList | undefined;
const themeListeners = new Set<(theme: ResolvedTheme) => void>();
const appearanceListeners = new Set<(appearance: ResolvedAppearance) => void>();

function asAppearance(v: unknown): Appearance {
  return v === "light" || v === "dark" ? v : "system";
}

/** A stored theme value and the legacy canvas tone, as one choice. Exported for the boot script's test. */
export function migrateStored(theme: string | null, tone: string | null): Appearance {
  if (theme === "dark") return "dark";
  if (theme !== null && LIGHTS.has(theme)) return "light";
  return tone === "neutral" ? "light" : "system";
}

function storage(): Storage | undefined {
  return globalThis.localStorage ?? undefined;
}

function readStored(): Appearance {
  try {
    const s = storage();
    return migrateStored(s?.getItem(KEY) ?? null, s?.getItem(LEGACY_TONE_KEY) ?? null);
  } catch {
    return "system";
  }
}

function store(appearance: Appearance): void {
  try {
    const s = storage();
    const value = STORED[appearance];
    if (value === null) s?.removeItem(KEY);
    else s?.setItem(KEY, value);
    s?.removeItem(LEGACY_TONE_KEY);
  } catch {
    /* storage blocked: the choice holds for this page */
  }
}

function osIsDark(): boolean {
  try {
    return globalThis.matchMedia?.(DARK_QUERY).matches === true;
  } catch {
    return false;
  }
}

function resolve(appearance: Appearance): ResolvedAppearance {
  if (appearance !== "system") return appearance;
  return osIsDark() ? "dark" : "light";
}

function notify(before: ResolvedAppearance, after: ResolvedAppearance): void {
  if (after === before) return;
  for (const fn of [...appearanceListeners]) fn(after);
  for (const fn of [...themeListeners]) fn(after);
}

/** The OS flipped: under System the dark block follows by itself; tell subscribers. */
function onOsChange(): void {
  if (getAppearance() !== "system") return;
  const after = resolve("system");
  notify(after === "dark" ? "light" : "dark", after);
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

function show(appearance: Appearance, doc: Document | undefined): void {
  const el = doc?.documentElement;
  if (el) {
    if (appearance === "system") el.removeAttribute(THEME_ATTR);
    else el.setAttribute(THEME_ATTR, appearance);
    el.removeAttribute(LEGACY_CANVAS_ATTR);
  }
  followOs(appearance === "system");
}

/** The viewer's choice: System unless they picked a theme. */
export function getAppearance(): Appearance {
  return chosen ?? readStored();
}

/** The theme on screen now: the pinned one, or the OS's under System (Light or Dark). */
export function getResolvedAppearance(): ResolvedAppearance {
  return resolve(getAppearance());
}

/** Show `appearance` on the editor now, with no reload, and remember it for this viewer. */
export function setAppearance(appearance: Appearance, doc: Document | undefined = globalThis.document): void {
  const before = getResolvedAppearance();
  chosen = asAppearance(appearance);
  show(chosen, doc);
  store(chosen);
  notify(before, getResolvedAppearance());
}

/** Calls `fn` with the resolved theme whenever it changes (a pick, or the OS under System). Returns unsubscribe. */
export function onAppearanceChange(fn: (appearance: ResolvedAppearance) => void): () => void {
  appearanceListeners.add(fn);
  return () => {
    appearanceListeners.delete(fn);
  };
}

/* ---------------------------------------------------------------- theme: System / Light / Dark (#218) */

/** Since #596 the theme and the appearance are the same three choices; these names stay for their callers. */
export type Theme = Appearance;
export const THEMES: readonly Theme[] = APPEARANCES;
/** Light or dark: what an `<img>` that needs the on-dark brand file asks. */
export type ResolvedTheme = ResolvedAppearance;

/** The viewer's theme: System, Light or Dark. */
export function getTheme(): Theme {
  return getAppearance();
}

/** Light or dark on screen now. */
export function getResolvedTheme(): ResolvedTheme {
  return getResolvedAppearance();
}

/** Pick System, Light or Dark. */
export function setTheme(theme: Theme, doc: Document | undefined = globalThis.document): void {
  setAppearance(theme, doc);
}

/** Calls `fn` when the editor goes from light to dark or back. Returns unsubscribe. */
export function onThemeChange(fn: (theme: ResolvedTheme) => void): () => void {
  themeListeners.add(fn);
  return () => {
    themeListeners.delete(fn);
  };
}

/* ---------------------------------------------------------------- canvas tone (#216): an alias that does nothing new */

export type CanvasTone = "warm" | "neutral";
/** @deprecated One light theme since #596: the tone is always "neutral". Kept until CanvasToneControl.tsx goes (#312). */
export const CANVAS_TONES: readonly CanvasTone[] = ["neutral"];

/** @deprecated Always "neutral": Light is the neutral theme (#596). */
export function getCanvasTone(): CanvasTone {
  return "neutral";
}

/** @deprecated Does nothing (#596): there is no warm light theme to switch to. */
export function setCanvasTone(_tone: CanvasTone, _doc: Document | undefined = globalThis.document): void {
  /* one light theme: nothing to change */
}

/* ---------------------------------------------------------------- boot */

/**
 * Put the stored choice on `<html>` and migrate every older stored value (see the header) to Light, Dark or System.
 * Boot calls this before first paint, so a pinned theme never flashes another. Returns the choice it applied.
 */
export function applyStoredAppearance(doc: Document | undefined = globalThis.document): Appearance {
  const appearance = getAppearance();
  show(appearance, doc);
  try {
    const s = storage();
    const theme = s?.getItem(KEY) ?? null;
    if (s?.getItem(LEGACY_TONE_KEY) != null || theme !== STORED[appearance]) store(appearance);
  } catch {
    /* storage blocked: nothing to migrate */
  }
  return appearance;
}
