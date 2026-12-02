/**
 * Window sizes (master doc › Canvas screens › V3-12 Dark, sizes and density › Window sizes; replaces E14 SY-5): 1440 and
 * up as drawn (xl); 1280 to 1439 the inspector is 280 px (lg); 1024 to 1279 one side panel at a time and Share folds
 * into the people island's ⋯ (md). The window's minimum is 1024 × 640; under 760 px tall it is short. The class is
 * written as `data-size` ("xl", "lg" or "md") and `data-short` on the editor's root, and `data-panel` while a rail panel
 * is open at md; editor CSS does the rest. The numbers and the safe area are layout/safeArea.ts.
 *
 * The fold order (layout/foldOrder.ts, MO-TH-3) runs here: at md, the inspector opening folds the rail panel back into
 * the rail and remembers it, and closing the inspector brings it back; a rail panel opened over the inspector hides
 * the inspector until it closes (the `data-panel` rule).
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { foldStep, type FoldState } from "./layout/foldOrder.js";
import { isShort, sizeClass, type SizeClass } from "./layout/safeArea.js";
import { panelLink } from "./panels/panelLink.js";
import type { ViewStore } from "./view.js";

export { sizeClass, type SizeClass };

const subscribe = (l: () => void) => {
  window.addEventListener("resize", l);
  return () => window.removeEventListener("resize", l);
};

/** The window's size class, live. */
export function useSizeClass(): SizeClass {
  return useSyncExternalStore(
    subscribe,
    () => sizeClass(window.innerWidth),
    () => "xl" as SizeClass,
  );
}

/** Whether the window is under 760 px tall, live. */
export function useShortWindow(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => isShort(window.innerHeight),
    () => false,
  );
}

export function useWindowSize(view: ViewStore): void {
  const size = useSizeClass();
  const short = useShortWindow();
  useEffect(() => {
    const root = document.querySelector<HTMLElement>('[data-testid="editor"]');
    if (!root) return;
    if (short) root.dataset.short = "";
    else delete root.dataset.short;
  }, [short]);
  useEffect(() => {
    const root = document.querySelector<HTMLElement>('[data-testid="editor"]');
    if (!root) return;
    root.dataset.size = size;
    if (size !== "md") return;
    // `data-panel` lets the CSS fold the inspector while a rail panel is open (a panel opened over a selection).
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
      unlink?.();
      delete root.dataset.panel;
    };
  }, [size, view]);
}

/**
 * The fold order's half that follows the inspector (V3-12 › Window sizes, T-TH-03, T-TH-06): the inspector calls it with
 * whether it is open; at md its opening folds the rail panel (remembered in the panel store's `folded`) and its closing
 * brings that panel back. Crossing out of md unfolds; crossing into md with both open folds the rail panel.
 */
export function useFoldOrder(view: ViewStore, inspectorOpen: boolean): void {
  const size = useSizeClass();
  const last = useRef<{ inspector: boolean; size: SizeClass } | null>(null);
  useEffect(() => {
    const prev = last.current ?? { inspector: false, size };
    last.current = { inspector: inspectorOpen, size };
    const panels = panelLink(view);
    if (!panels) return;
    const p = panels.getState();
    const now: FoldState = { panel: p.open, folded: p.folded, inspector: prev.inspector, inspectorFolded: false };
    let next = now;
    if (prev.size !== size) next = foldStep(size, { ...next, inspector: prev.inspector }, { type: "size" });
    if (prev.inspector !== inspectorOpen) next = foldStep(size, next, { type: "inspector", open: inspectorOpen });
    if (next.panel !== p.open || next.folded !== p.folded) p.setFold(next.panel, next.folded);
  }, [view, inspectorOpen, size]);
}
