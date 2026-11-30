/**
 * How the canvas (the overlay's selection chip, OV-3 "Click: shows it in Layers") reaches the rail's panel store of the
 * same editor window: the rail links its store to the window's view store, and the chip looks it up by the view store
 * it already has. A WeakMap, so a window's link goes with its stores (the same shape as layers/overlayLink.ts).
 */
import type { ViewStore } from "../view.js";
import type { PanelStore } from "./store.js";

const links = new WeakMap<ViewStore, PanelStore>();

/** Links the rail's `panels` to `view`; returns the unlink. */
export function linkPanels(view: ViewStore, panels: PanelStore): () => void {
  links.set(view, panels);
  return () => {
    if (links.get(view) === panels) links.delete(view);
  };
}

/** The rail's panel store for `view`, or null when no rail is mounted (a canvas alone, in tests). */
export function panelLink(view: ViewStore): PanelStore | null {
  return links.get(view) ?? null;
}
