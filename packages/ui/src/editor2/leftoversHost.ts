/** What only the desktop app can do for editor 2: Quit in the mark's menu, and the system's own notifications. */
import type { EditorCommands } from "@inspa/editor";

type Invoke = (cmd: string, args: object) => Promise<unknown>;

interface DesktopWindow {
  __TAURI__?: { window?: { getCurrentWindow?: () => { close: () => Promise<void> } }; core?: { invoke?: Invoke } };
  /** The desktop app calls this when a notification is clicked, once its window is in front (apps/desktop, notify.rs). */
  __inspaNotificationClick?: (tag: string) => void;
}

/** As many notifications as the desktop app remembers (notify.rs, `KEEP`). */
const KEEP = 64;

/** Notifications through the desktop app: a click on one runs the latest `onClick` its tag was shown with. */
function nativeNotify(win: DesktopWindow, invoke: Invoke): NonNullable<EditorCommands["notify"]> {
  const clicks = new Map<string, () => void>();
  win.__inspaNotificationClick = (tag) => clicks.get(tag)?.();
  return ({ title, body, tag }, onClick) => {
    clicks.delete(tag);
    clicks.set(tag, onClick);
    if (clicks.size > KEEP) clicks.delete(clicks.keys().next().value!);
    // Not shown: the window's own toast still says it.
    void invoke("notify", { title, body, tag }).catch(() => undefined);
  };
}

export function leftoverCommands(win: object = window): Pick<EditorCommands, "quit" | "notify"> {
  const desktop = win as DesktopWindow;
  const closeWindow = desktop.__TAURI__?.window?.getCurrentWindow;
  const invoke = desktop.__TAURI__?.core?.invoke;
  return {
    // Only the desktop app has a window to close; in a browser tab the menu leaves Quit out.
    ...(closeWindow ? { quit: () => void closeWindow().close() } : {}),
    ...(invoke ? { notify: nativeNotify(desktop, invoke) } : {}),
  };
}
