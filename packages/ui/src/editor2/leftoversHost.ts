/** The mark's menu for editor 2: Quit (desktop app only). */
import type { EditorCommands } from "@inspa/editor";

interface TauriWindow {
  __TAURI__?: { window?: { getCurrentWindow?: () => { close: () => Promise<void> } } };
}

export function leftoverCommands(): Pick<EditorCommands, "quit"> {
  const closeWindow = (window as unknown as TauriWindow).__TAURI__?.window?.getCurrentWindow;
  return {
    // Only the desktop app has a window to close; in a browser tab the menu leaves Quit out.
    ...(closeWindow ? { quit: () => void closeWindow().close() } : {}),
  };
}
