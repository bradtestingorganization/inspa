/**
 * The rail's keys (master doc › E14 System, SY-1, "Chrome"): ⌘1 to ⌘7 open and close the rail's panels, and `\`
 * closes whichever is open. ⌘ is Ctrl on Windows and Linux. Matched on `code`, as the shell's keys are (keys.ts), so
 * a keyboard layout doesn't change them. `\` stays quiet while a text field has focus (typing a backslash in the
 * search is typing); ⌘1 to ⌘7 work everywhere, they change nothing in the project.
 *
 * With the chrome hidden (⌘\), ⌘1 to ⌘7 bring it back with that panel open, as ⇧H does History and M the minimap.
 */
import { useEffect } from "react";
import type { Depth } from "../session.js";
import { isTextField } from "../keys.js";
import type { ViewStore } from "../view.js";
import { PANELS, shownAt, type PanelId, type PanelStore } from "./store.js";

export type PanelKeyAction = { toggle: PanelId } | { close: true } | null;

type KeyLike = Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "target">;

const DIGITS: Record<string, number> = {
  Digit1: 1,
  Digit2: 2,
  Digit3: 3,
  Digit4: 4,
  Digit5: 5,
  Digit6: 6,
  Digit7: 7,
  Numpad1: 1,
  Numpad2: 2,
  Numpad3: 3,
  Numpad4: 4,
  Numpad5: 5,
  Numpad6: 6,
  Numpad7: 7,
};

/** What a key does to the rail, at `depth` with `open` the panel open now. */
export function panelKeyAction(e: KeyLike, depth: Depth, open: PanelId | null): PanelKeyAction {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && !e.shiftKey && !e.altKey) {
    const n = DIGITS[e.code];
    const def = n ? PANELS.find((p) => p.key === n) : undefined;
    return def && shownAt(def.id, depth) ? { toggle: def.id } : null;
  }
  if (!mod && !e.shiftKey && !e.altKey && e.code === "Backslash" && open && !isTextField(e.target)) return { close: true };
  return null;
}

export function usePanelKeys(store: PanelStore, view: ViewStore): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const action = panelKeyAction(e, view.getState().depth, store.getState().open);
      if (!action) return;
      e.preventDefault();
      if ("close" in action) {
        store.getState().close();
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
