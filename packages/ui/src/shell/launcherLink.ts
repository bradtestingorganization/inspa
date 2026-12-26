import type { TabLink } from "./tabLink.js";

/** Home's address, opening the project in `folder` when there is one (launcher/Launcher.tsx reads `?open=`). */
export function launcherLink(home: string, folder?: string): string {
  if (!folder) return home;
  const url = new URL(home);
  url.searchParams.set("open", folder);
  return url.toString();
}

interface TauriGlobal {
  dialog?: { open?: (options: object) => Promise<unknown> };
  core?: { invoke?: (cmd: string, args: object) => Promise<unknown> };
}

/** The same dialog for a page in a tab, which asks the window around it; null in a browser. */
export function folderPickerIn(link: TabLink, title: string): (() => Promise<string | null>) | null {
  if (!link.desktop) return null;
  return () =>
    new Promise((resolve, reject) => {
      const off = link.on((m) => {
        if (m.type !== "inspa:window-folder") return;
        off();
        if (m.folder === undefined) reject(new Error("The folder dialog didn't open"));
        else resolve(m.folder);
      });
      link.send({ type: "inspa:tab-pick-folder", title });
    });
}

/** The desktop app's native folder dialog (Tauri's dialog plugin), or null in a browser. */
export function nativeFolderPicker(win: object = window, title = "Open a folder"): (() => Promise<string | null>) | null {
  const tauri = (win as { __TAURI__?: TauriGlobal }).__TAURI__;
  const open = tauri?.dialog?.open;
  const invoke = tauri?.core?.invoke;
  if (!open && !invoke) return null;
  return async () => {
    const options = { directory: true, multiple: false, title };
    const picked = open ? await open(options) : await invoke!("plugin:dialog|open", { options });
    return typeof picked === "string" && picked ? picked : null;
  };
}
