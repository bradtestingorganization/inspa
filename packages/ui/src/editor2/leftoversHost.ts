/** What only the desktop app can do for editor 2: Quit in the mark's menu, and the system's own notifications. */
import type { EditorCommands } from "@inspa/editor";
import type { TabLink } from "../shell/tabLink.js";

type Invoke = (cmd: string, args: object) => Promise<unknown>;

interface DesktopWindow {
  __TAURI__?: { window?: { getCurrentWindow?: () => { close: () => Promise<void> } }; core?: { invoke?: Invoke } };
  /** The desktop app calls this when a notification is clicked, once its window is in front (apps/desktop, notify.rs). */
  __inspaNotificationClick?: (tag: string) => void;
}

/** As many notifications as the desktop app remembers (notify.rs, `KEEP`). */
const KEEP = 64;

/** Notifications shown by `show`: a click on one (`onClicked`) runs the latest `onClick` its tag was shown with. */
function notifyThrough(
  show: (n: { title: string; body: string; tag: string }) => void,
  onClicked: (clicked: (tag: string) => void) => void,
): NonNullable<EditorCommands["notify"]> {
  const clicks = new Map<string, () => void>();
  onClicked((tag) => clicks.get(tag)?.());
  return ({ title, body, tag }, onClick) => {
    clicks.delete(tag);
    clicks.set(tag, onClick);
    if (clicks.size > KEEP) clicks.delete(clicks.keys().next().value!);
    show({ title, body, tag });
  };
}

export function leftoverCommands(win: object = window, link: TabLink | null = null): Pick<EditorCommands, "quit" | "notify"> {
  const desktop = win as DesktopWindow;
  const closeWindow = desktop.__TAURI__?.window?.getCurrentWindow;
  const invoke = desktop.__TAURI__?.core?.invoke;
  // In a tab only the window around it reaches the desktop app; in a browser it uses the browser's own notifications.
  if (link)
    return {
      notify: notifyThrough(
        (n) => link.send({ type: "inspa:tab-notify", ...n }),
        (clicked) => void link.on((m) => m.type === "inspa:window-notified" && clicked(m.tag)),
      ),
    };
  return {
    // Only the desktop app has a window to close; in a browser tab the menu leaves Quit out.
    ...(closeWindow ? { quit: () => void closeWindow().close() } : {}),
    ...(invoke
      ? {
          notify: notifyThrough(
            // Not shown: the window's own toast still says it.
            (n) => void invoke("notify", { ...n }).catch(() => undefined),
            (clicked) => (desktop.__inspaNotificationClick = clicked),
          ),
        }
      : {}),
  };
}
