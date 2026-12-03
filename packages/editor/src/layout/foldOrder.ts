/**
 * The fold order between the two side panels (master doc › Canvas screens › V3-12 › Window sizes, MO-TH-3): from 1024
 * to 1279 (md) one side panel shows at a time, and the person never has to close one to open the other. Opening the
 * inspector folds the rail panel back into the rail and remembers it; closing the inspector brings it back. Opening a
 * rail panel folds the inspector until that panel closes. A panel the person opens or closes themselves replaces the
 * memory. Widening past 1279 unfolds; narrowing into md with both open folds the rail panel.
 *
 * A pure step: windowSize.ts feeds it the inspector's and the panel store's changes and writes the result back.
 */
import type { PanelId } from "../panels/store.js";
import type { SizeClass } from "./safeArea.js";

export interface FoldState {
  /** The rail panel that shows. */
  panel: PanelId | null;
  /** The rail panel the inspector folded away, to bring back when it closes. */
  folded: PanelId | null;
  /** The inspector is open (something is selected, or it is pinned). */
  inspector: boolean;
  /** The inspector is open but folded away by a rail panel. */
  inspectorFolded: boolean;
}

export type FoldEvent = { type: "inspector"; open: boolean } | { type: "panel"; open: PanelId | null } | { type: "size" };

export const CLEAR_FOLD: FoldState = Object.freeze({ panel: null, folded: null, inspector: false, inspectorFolded: false });

export function foldStep(size: SizeClass, s: FoldState, e: FoldEvent): FoldState {
  const narrow = size === "md";
  switch (e.type) {
    case "inspector":
      if (e.open) {
        if (narrow && s.panel) return { panel: null, folded: s.panel, inspector: true, inspectorFolded: false };
        return { ...s, inspector: true, inspectorFolded: false };
      }
      return { panel: s.panel ?? s.folded, folded: null, inspector: false, inspectorFolded: false };
    case "panel":
      return { ...s, panel: e.open, folded: null, inspectorFolded: narrow && s.inspector && e.open !== null };
    case "size":
      if (!narrow) return { ...s, panel: s.panel ?? s.folded, folded: null, inspectorFolded: false };
      if (s.panel && s.inspector && !s.inspectorFolded) return { ...s, panel: null, folded: s.panel };
      return s;
  }
}
