/**
 * Layer model (see the task report): Home lists projects; a project is a folder with its own session and daemon (its own
 * port, so its own browser origin); the canvas state of one project (selection, frame boxes, spread, the drawn scene)
 * lives in that origin's localStorage. A port that is reused by ANOTHER project would hand it the last one's state, so
 * the browser remembers whose state it holds, and a different project starts clean. Reopening the same project keeps it.
 * Keys that already carry the project or draft in their name (camera, draft scenes, dismissed checks) are not touched.
 */
const OWNER_KEY = "inspa.editor.owner";
/** The theme this person looks at the project's app in. */
export const APP_THEME_KEY = "inspa.editor.appTheme";
/** Per-project state stored under one fixed key: it would leak to the next project on this origin. */
export const PROJECT_KEYS = ["inspa:last-selection", "inspa.editor.frameBoxes", "inspa.editor.spread", "inspa:canvas-scene", APP_THEME_KEY] as const;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Records `project` as this origin's owner. Returns true when another project's state was cleared (the page should reload). */
export function claimProjectState(project: string, storage: Store | null = safe()): boolean {
  if (!storage || !project) return false;
  try {
    const owner = storage.getItem(OWNER_KEY);
    if (owner === project) return false;
    storage.setItem(OWNER_KEY, project);
    if (owner === null) return false; // first visit: nothing of another project's to clear
    for (const k of PROJECT_KEYS) storage.removeItem(k);
    return true;
  } catch {
    return false;
  }
}

function safe(): Store | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function readAppTheme(): "light" | "dark" | null {
  try {
    const t = safe()?.getItem(APP_THEME_KEY);
    return t === "light" || t === "dark" ? t : null;
  } catch {
    return null;
  }
}

export function saveAppTheme(theme: "light" | "dark"): void {
  try {
    safe()?.setItem(APP_THEME_KEY, theme);
  } catch {
    /* kept for this visit only */
  }
}
