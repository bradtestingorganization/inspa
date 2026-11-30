/**
 * Window sizes (master doc › E14 SY-5): 1440 and up as drawn; 1280 to 1439 the inspector is 280 px and the rail panel
 * 248 px; 1024 to 1279 one side panel at a time (opening the inspector closes the rail panel), Share folds into the
 * people island's ⋯. The window's minimum is 1024 × 640. The class is written as `data-size` on the editor's root
 * ("wide", "mid" or "tight") and `data-panel` while a rail panel is open; editor.css does the rest.
 */
import { useEffect, useSyncExternalStore } from "react";
import { panelLink } from "./panels/panelLink.js";
import type { ViewStore } from "./view.js";

export type SizeClass = "wide" | "mid" | "tight";

export function sizeClass(width: number): SizeClass {
  return width >= 1440 ? "wide" : width >= 1280 ? "mid" : "tight";
}

const subscribe = (l: () => void) => {
  window.addEventListener("resize", l);
  return () => window.removeEventListener("resize", l);
};

/** The window's size class, live. */
export function useSizeClass(): SizeClass {
  return useSyncExternalStore(
    subscribe,
    () => sizeClass(window.innerWidth),
    () => "wide" as SizeClass,
  );
}

export function useWindowSize(view: ViewStore): void {
  const size = useSizeClass();
  useEffect(() => {
    const root = document.querySelector<HTMLElement>('[data-testid="editor"]');
    if (!root) return;
    root.dataset.size = size;
    if (size !== "tight") return;
    // The inspector opening (a selection) closes the rail panel.
    let sel = view.getState().selection.length > 0;
    const off = view.subscribe((s) => {
      const has = s.selection.length > 0;
      if (has && !sel) panelLink(view)?.getState().close();
      sel = has;
    });
    // `data-panel` lets the CSS hide the inspector while a panel is open (a panel opened over a selection).
    let unlink: (() => void) | undefined;
    const attach = () => {
      const panels = panelLink(view);
      if (!panels) return;
      const set = () => (panels.getState().open ? (root.dataset.panel = "") : delete root.dataset.panel);
      set();
      unlink = panels.subscribe(set);
    };
    const t = setTimeout(attach, 0);
    return () => {
      clearTimeout(t);
      off();
      unlink?.();
      delete root.dataset.panel;
    };
  }, [size, view]);
}
