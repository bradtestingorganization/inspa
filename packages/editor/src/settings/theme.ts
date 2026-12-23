/**
 * Settings › Appearance › Theme (#586, master doc › E14 System › SY-4 "Two themes"; Decisions › Themes, 29 Nov):
 * System, Light or Dark, on the editor's own <html> (never on a frame: the user's app is not themed).
 *
 * The same storage contract as the host's appearance module (packages/ui/src/kit/appearance.ts, #596), so the boot
 * script picks the choice up before first paint: one key, `inspa:chrome-theme`, "light" or "dark", nothing for
 * System; `data-theme` on <html>, none for System (tokens.css follows the OS).
 */
export type Theme = "system" | "light" | "dark";
export const THEMES: ReadonlyArray<{ id: Theme; label: string }> = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

const KEY = "inspa:chrome-theme";

export function readTheme(doc: Document = document): Theme {
  const attr = doc.documentElement.getAttribute("data-theme");
  if (attr === "light" || attr === "dark") return attr;
  try {
    const v = localStorage.getItem(KEY);
    return v === "dark" ? "dark" : v === "light" ? "light" : "system";
  } catch {
    return "system";
  }
}

/**
 * V3-12 MO-TH-1: a theme switch is one crossfade of the whole window. `update` (the DOM change, done synchronously) runs
 * inside a view transition: the old theme's snapshot fades 1 → 0 over 220 ms, linear, above the new one (editor.css
 * ::view-transition-*). No element runs its own colour transition. Without the View Transition API, or under reduced
 * motion, it is an instant swap. A switch during the fade starts from the current composite (the browser's own rule).
 * An OS-driven change (System) is not snapshotted: it swaps at once.
 */
export function switchTheme(update: () => void, doc: Document = document): void {
  const start = (doc as Document & { startViewTransition?: (cb: () => void) => unknown }).startViewTransition;
  const view = doc.defaultView;
  const reduce = !!view?.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (typeof start !== "function" || reduce) {
    update();
    return;
  }
  start.call(doc, update);
}

export function writeTheme(theme: Theme, doc: Document = document): void {
  const root = doc.documentElement;
  if (theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme);
  try {
    // Home and the other projects are on other ports: they read the choice from here (public/appearance-boot.js).
    doc.cookie = `inspa-theme=${theme}; path=/; max-age=31536000; samesite=strict`;
    if (theme === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
  } catch {
    // Blocked storage: the theme holds until the page reloads.
  }
}

/**
 * V3-12 MO-TH-1: when "System" is active and the OS toggles light/dark, run one 220 ms view-transition crossfade
 * by temporarily holding the previous theme for the old snapshot and removing `data-theme` in the transition callback.
 */
export function watchOsThemeCrossfade(doc: Document = document): () => void {
  const win = doc.defaultView;
  const mq = typeof win?.matchMedia === "function" ? win.matchMedia("(prefers-color-scheme: dark)") : null;
  if (!mq) return () => {};
  const onChange = () => {
    if (readTheme(doc) !== "system") return;
    const root = doc.documentElement;
    // mq.matches already holds the new OS value; pin the previous one momentarily so startViewTransition captures it.
    root.setAttribute("data-theme", mq.matches ? "light" : "dark");
    switchTheme(() => root.removeAttribute("data-theme"), doc);
  };
  mq.addEventListener?.("change", onChange);
  return () => mq.removeEventListener?.("change", onChange);
}
