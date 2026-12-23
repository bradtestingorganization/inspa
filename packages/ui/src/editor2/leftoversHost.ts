/** The mark's menu for editor 2: What's new, and Quit (desktop app only). */
import type { EditorCommands } from "@inspa/editor";

const REPO = "https://github.com/bradtestingorganization/inspa";

interface TauriWindow {
  __TAURI__?: { window?: { getCurrentWindow?: () => { close: () => Promise<void> } } };
}

export function leftoverCommands(): Pick<EditorCommands, "whatsNew" | "quit"> {
  const closeWindow = (window as unknown as TauriWindow).__TAURI__?.window?.getCurrentWindow;
  return {
    whatsNew: () => void window.open(`${REPO}/releases`, "_blank", "noopener"),
    // Only the desktop app has a window to close; in a browser tab the menu leaves Quit out.
    ...(closeWindow ? { quit: () => void closeWindow().close() } : {}),
  };
}
