/**
 * Where the editor sends the launcher (the projects home): `?open=<folder>` opens that folder as a project (resolved
 * fresh by the launcher, never a remembered session), `?focus=open|new|recent` lands on that screen. No query is the
 * launcher's plain home.
 */
export type LauncherIntent = { open: string } | { focus: "open" | "new" | "recent"; draft?: "blank" | "prompt" } | null;

export function launcherLink(base: string, intent: LauncherIntent): string {
  if (!intent) return base;
  const u = new URL(base);
  if ("open" in intent) u.searchParams.set("open", intent.open);
  else {
    u.searchParams.set("focus", intent.focus);
    if (intent.draft) u.searchParams.set("draft", intent.draft);
  }
  return u.toString();
}

/** Whether `s` is a folder's full path (macOS and Linux `/…`, Windows `C:\\…` or `\\\\server\\…`), which `?open=` can take. */
export function isFolderPath(s: string): boolean {
  return s.startsWith("/") || s.startsWith("\\\\") || /^[A-Za-z]:[\\/]/.test(s);
}

interface TauriGlobal {
  dialog?: { open?: (options: object) => Promise<unknown> };
  core?: { invoke?: (cmd: string, args: object) => Promise<unknown> };
}

/** The desktop app's native folder dialog (Tauri's dialog plugin), or null in a browser. */
export function nativeFolderPicker(win: object = window): (() => Promise<string | null>) | null {
  const tauri = (win as { __TAURI__?: TauriGlobal }).__TAURI__;
  const open = tauri?.dialog?.open;
  const invoke = tauri?.core?.invoke;
  if (!open && !invoke) return null;
  return async () => {
    const options = { directory: true, multiple: false, title: "Open a folder" };
    const picked = open ? await open(options) : await invoke!("plugin:dialog|open", { options });
    return typeof picked === "string" && picked ? picked : null;
  };
}

/** The intent in a launcher address's query (`location.search`), or null. */
export function launcherIntent(search: string): LauncherIntent {
  const q = new URLSearchParams(search);
  const open = q.get("open")?.trim();
  if (open) return { open };
  const focus = q.get("focus");
  if (focus !== "open" && focus !== "new" && focus !== "recent") return null;
  const draft = q.get("draft");
  return draft === "blank" || draft === "prompt" ? { focus, draft } : { focus };
}
