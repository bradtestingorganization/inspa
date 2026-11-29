/**
 * Which editor opens (#312, master doc › E00 Editor overhaul): the new one (@inspa/editor) is behind a switch until it
 * passes C01 to C10, and the classic shell (Home and App) stays untouched under it. In the order they win:
 *
 * 1. `?editor=2` (or `?editor=1` for the classic one) in the editor's address: for one visit, and for tests.
 * 2. Settings › New editor: the designer's own choice, kept in this browser.
 * 3. `INSPA_EDITOR=2` where inspa runs, as the server's `/api/config` says it (`editor: 2`).
 * 4. Otherwise the classic editor.
 */

export const NEW_EDITOR_KEY = "inspa.editor";

export type EditorChoice = "new" | "classic";

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** What the address asks for, if anything. */
export function choiceFromSearch(search: string): EditorChoice | null {
  const v = new URLSearchParams(search).get("editor");
  return v === "2" ? "new" : v === "1" ? "classic" : null;
}

/** Settings › New editor, if the designer has set it in this browser. */
export function readNewEditorSetting(store: Storage | null = storage()): EditorChoice | null {
  try {
    const v = store?.getItem(NEW_EDITOR_KEY);
    return v === "2" ? "new" : v === "1" ? "classic" : null;
  } catch {
    return null;
  }
}

export function writeNewEditorSetting(on: boolean, store: Storage | null = storage()): void {
  try {
    store?.setItem(NEW_EDITOR_KEY, on ? "2" : "1");
  } catch {
    // A browser that keeps nothing: the switch holds for this visit only.
  }
}

/** The choice made before the server is asked (1 and 2 above); null = ask the server. */
export function localChoice(search: string, store: Storage | null = storage()): EditorChoice | null {
  return choiceFromSearch(search) ?? readNewEditorSetting(store);
}

/** The server's word (3 above): `editor: 2` in `/api/config`. */
export function choiceFromConfig(config: unknown): EditorChoice {
  return config && typeof config === "object" && (config as { editor?: unknown }).editor === 2 ? "new" : "classic";
}

/**
 * The editor to open: the local choice at once, else the server's, asked with a short timeout so a slow or missing
 * server never holds the first paint for long (it falls back to the classic editor).
 */
export async function chooseEditor(search: string, fetchConfig: () => Promise<unknown>, timeoutMs = 400, store: Storage | null = storage()): Promise<EditorChoice> {
  const local = localChoice(search, store);
  if (local) return local;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<EditorChoice>((resolve) => {
    timer = setTimeout(() => resolve("classic"), timeoutMs);
  });
  try {
    return await Promise.race([fetchConfig().then(choiceFromConfig, () => "classic" as const), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The address without `?editor=…`, so the next load follows the setting. */
export function withoutEditorParam(href: string): string {
  const url = new URL(href);
  url.searchParams.delete("editor");
  return url.toString();
}
