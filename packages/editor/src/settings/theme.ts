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

export function writeTheme(theme: Theme, doc: Document = document): void {
  const root = doc.documentElement;
  if (theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme);
  try {
    if (theme === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
  } catch {
    // Blocked storage: the theme holds until the page reloads.
  }
}
