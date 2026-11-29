/**
 * Appearance, per viewer (#463, master doc > E14 System > SY-4 "Three themes"; DS-Dark > Rules > 'System by default'):
 * the editor's theme, on the editor's own `<html>`. Four choices:
 *
 *   System         no attribute: tokens.css's `prefers-color-scheme` block follows the OS live (Warm light or Dark)
 *   Warm light     `data-theme="light"`, the default look
 *   Neutral light  `data-theme="light" data-canvas="neutral"`: grounds, fills and lines go grey for colour work
 *                  (@inspa/kit/tokens-neutral.css); ink and signals stay the light theme's
 *   Dark           `data-theme="dark"`, DS-Dark's tokens
 *
 * `data-theme` is pinned by theme-force.css (made from tokens.css) whatever the OS says. Neutral rides on
 * `data-theme="light"` so every rule that tells light from dark already treats it as light; it has no dark form.
 * Under System a `matchMedia` listener tells subscribers when the OS flips. The user's app is never recoloured
 * (DS-Dark > Rules): only the document passed in, the editor's, is touched.
 *
 * Storage: one key, `inspa:chrome-theme` (the key chromeTheme.ts wrote, so older picks hold): "light" is Warm light,
 * "neutral" Neutral light, "dark" Dark, nothing System. The old canvas tone (#216, `inspa:canvas-tone`, which changed
 * only the ground behind the frames and could sit under Dark) folds into it: a stored "neutral" tone becomes Neutral
 * light unless the theme was pinned Dark, which stays Dark; `applyStoredAppearance()` then rewrites the key and drops
 * the tone. When storage is missing or blocked the choice lasts until the page reloads. Call
 * `applyStoredAppearance()` at boot, before first paint (public/appearance-boot.js does the same in <head>), so
 * nothing flashes.
 *
 * The older two-control API (Theme: System / Light / Dark, and the Warm / Neutral canvas tone) still works, as views
 * of the one choice, until Settings > Appearance shows the four choices (#312): Light keeps Neutral if it was on.
 */

/* ---------------------------------------------------------------- the four choices (#463) */

export type Appearance = "system" | "warm" | "neutral" | "dark";
export const APPEARANCES: readonly Appearance[] = ["system", "warm", "neutral", "dark"];
/** What Settings > Appearance calls each choice (E14 SY-4). */
export const APPEARANCE_LABELS: Readonly<Record<Appearance, string>> = {
  system: "System",
  warm: "Warm light",
  neutral: "Neutral light",
  dark: "Dark",
};
/** What the editor shows: the pinned theme, or the OS's under System. */
export type ResolvedAppearance = Exclude<Appearance, "system">;

const KEY = "inspa:chrome-theme";
/** The canvas tone's key (#216), read once to migrate it. */
const LEGACY_TONE_KEY = "inspa:canvas-tone";
const THEME_ATTR = "data-theme";
const NEUTRAL_ATTR = "data-canvas";
const DARK_QUERY = "(prefers-color-scheme: dark)";

/** The stored value for each choice; System stores nothing. */
const STORED: Readonly<Record<Appearance, string | null>> = { system: null, warm: "light", neutral: "neutral", dark: "dark" };

/** The choice made on this page, which wins over storage (storage may have refused it). */
let chosen: Appearance | undefined;
/** The OS query we listen to, only while the choice is System. */
let osQuery: MediaQueryList | undefined;
const themeListeners = new Set<(theme: ResolvedTheme) => void>();
const appearanceListeners = new Set<(appearance: ResolvedAppearance) => void>();

function asAppearance(v: unknown): Appearance {
  return v === "warm" || v === "neutral" || v === "dark" ? v : "system";
}

/** A stored theme value and the legacy canvas tone, as one choice. */
function fromStored(theme: string | null, tone: string | null): Appearance {
  const pinned: Appearance = theme === "light" ? "warm" : theme === "neutral" ? "neutral" : theme === "dark" ? "dark" : "system";
  return tone === "neutral" && pinned !== "dark" ? "neutral" : pinned;
}

function storage(): Storage | undefined {
  return globalThis.localStorage ?? undefined;
}

function readStored(): Appearance {
  try {
    const s = storage();
    return fromStored(s?.getItem(KEY) ?? null, s?.getItem(LEGACY_TONE_KEY) ?? null);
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
  return osIsDark() ? "dark" : "warm";
}

const themeOf = (a: ResolvedAppearance): ResolvedTheme => (a === "dark" ? "dark" : "light");

function notify(before: ResolvedAppearance, after: ResolvedAppearance): void {
  if (after === before) return;
  for (const fn of [...appearanceListeners]) fn(after);
  if (themeOf(after) !== themeOf(before)) for (const fn of [...themeListeners]) fn(themeOf(after));
}

/** The OS flipped: under System the dark block follows by itself; tell subscribers. */
function onOsChange(): void {
  if (getAppearance() !== "system") return;
  const after = resolve("system");
  notify(after === "dark" ? "warm" : "dark", after);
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
    else el.setAttribute(THEME_ATTR, appearance === "dark" ? "dark" : "light");
    if (appearance === "neutral") el.setAttribute(NEUTRAL_ATTR, "neutral");
    else el.removeAttribute(NEUTRAL_ATTR);
  }
  followOs(appearance === "system");
}

/** The viewer's choice: System unless they picked a theme. */
export function getAppearance(): Appearance {
  return chosen ?? readStored();
}

/** The theme on screen now: the pinned one, or the OS's under System (Warm light or Dark). */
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

export type Theme = "system" | "light" | "dark";
export const THEMES: readonly Theme[] = ["system", "light", "dark"];
/** Light or dark: what an `<img>` that needs the on-dark brand file asks. Neutral light is light. */
export type ResolvedTheme = "light" | "dark";

/** The viewer's theme: System, Light (warm or neutral) or Dark. */
export function getTheme(): Theme {
  const a = getAppearance();
  return a === "system" ? "system" : a === "dark" ? "dark" : "light";
}

/** Light or dark on screen now. */
export function getResolvedTheme(): ResolvedTheme {
  return themeOf(getResolvedAppearance());
}

/** Pick System, Light or Dark. Light keeps Neutral light if that is on, and is Warm light otherwise. */
export function setTheme(theme: Theme, doc: Document | undefined = globalThis.document): void {
  if (theme === "dark") setAppearance("dark", doc);
  else if (theme === "light") setAppearance(getAppearance() === "neutral" ? "neutral" : "warm", doc);
  else setAppearance("system", doc);
}

/** Calls `fn` when the editor goes from light to dark or back (Warm to Neutral does not count). Returns unsubscribe. */
export function onThemeChange(fn: (theme: ResolvedTheme) => void): () => void {
  themeListeners.add(fn);
  return () => {
    themeListeners.delete(fn);
  };
}

/* ---------------------------------------------------------------- canvas tone (#216), now a view of Neutral light */

export type CanvasTone = "warm" | "neutral";
export const CANVAS_TONES: readonly CanvasTone[] = ["warm", "neutral"];

/** "neutral" while Neutral light is on, "warm" otherwise. */
export function getCanvasTone(): CanvasTone {
  return getAppearance() === "neutral" ? "neutral" : "warm";
}

/** "neutral" picks Neutral light (from any theme, Dark included: neutral has no dark form); "warm" turns Neutral light
 * back into Warm light and leaves any other choice alone. */
export function setCanvasTone(tone: CanvasTone, doc: Document | undefined = globalThis.document): void {
  if (tone === "neutral") setAppearance("neutral", doc);
  else if (getAppearance() === "neutral") setAppearance("warm", doc);
}

/* ---------------------------------------------------------------- boot */

/**
 * Put the stored choice on `<html>`, and fold a legacy canvas tone into the stored theme. Boot calls this before first
 * paint, so a pinned theme never flashes another. Returns the canvas tone it applied ("neutral" for Neutral light).
 */
export function applyStoredAppearance(doc: Document | undefined = globalThis.document): CanvasTone {
  const appearance = getAppearance();
  show(appearance, doc);
  try {
    if (storage()?.getItem(LEGACY_TONE_KEY) != null) store(appearance);
  } catch {
    /* storage blocked: nothing to migrate */
  }
  return appearance === "neutral" ? "neutral" : "warm";
}
