/**
 * The rail's keys: ⌘1 and ⌘2 show the frames or the library, ⌘3 to ⌘5 open and close Chat, History and Context, from
 * anywhere, and `\` closes whichever is open (not in a text field: there it types). ⌘ is Ctrl on Windows and Linux. Matched on `code`, so a keyboard layout
 * doesn't change them. With the chrome hidden (⌘\), they bring it back with that part open.
 */
import { useEffect } from "react";
import { isTextField } from "../keys.js";
import type { CanvasId, ViewStore } from "../view.js";
import { CANVASES, PANELS, type PanelId, type PanelStore } from "./store.js";

export type PanelKeyAction = { toggle: PanelId } | { canvas: CanvasId } | { close: true } | null;

type KeyLike = Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "target">;

const DIGITS: Record<string, number> = {
  Digit1: 1,
  Digit2: 2,
  Digit3: 3,
  Digit4: 4,
  Digit5: 5,
  Numpad1: 1,
  Numpad2: 2,
  Numpad3: 3,
  Numpad4: 4,
  Numpad5: 5,
};

/** What a key does to the left panel, with `open` the part open now. */
export function panelKeyAction(e: KeyLike, open: PanelId | null): PanelKeyAction {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && !e.shiftKey && !e.altKey) {
    const n = DIGITS[e.code];
    const canvas = CANVASES.find((c) => c.key === n);
    if (canvas) return { canvas: canvas.id };
    const def = n ? PANELS.find((p) => p.key === n) : undefined;
    return def ? { toggle: def.id } : null;
  }
  if (!mod && !e.shiftKey && !e.altKey && e.code === "Backslash" && open && !isTextField(e.target)) return { close: true };
  return null;
}

export function usePanelKeys(store: PanelStore, view: ViewStore): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const action = panelKeyAction(e, store.getState().open);
      if (!action) return;
      e.preventDefault();
      if ("close" in action) {
        store.getState().close();
        return;
      }
      if ("canvas" in action) {
        if (view.getState().chromeHidden) view.getState().toggleChrome();
        view.getState().setCanvas(action.canvas);
        return;
      }
      if (view.getState().chromeHidden) {
        view.getState().toggleChrome();
        store.getState().setOpen(action.toggle);
        return;
      }
      store.getState().toggle(action.toggle);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [store, view]);
}
