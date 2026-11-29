/**
 * The selection's stores for the whole editor (#545): the overlay store is made here, once per editor, instead of
 * inside the canvas's overlay layer, so the chrome (the inspector) reads the same selection the canvas draws; the
 * inspector store sits beside it. `<OverlayLayer>` takes the overlay store from this context (and still makes its own
 * when a canvas is mounted alone).
 *
 * It also makes a press on a frame's header (anything on the frame but its page) select the frame alone: the canvas
 * selects the frame there, but when that frame is already selected because one of its elements is, the view store
 * doesn't change, so the overlay's join to it (overlay/selection.ts) never clears the elements.
 */
import { useEffect, useState, type ReactNode } from "react";
import { createOverlayStore, OverlayContext } from "../overlay/selection.js";
import { useViewApi } from "../stores.js";
import { createInspectorStore, InspectorContext } from "./store.js";

export function InspectorProvider({ children }: { children: ReactNode }) {
  const view = useViewApi();
  const [overlay] = useState(() => createOverlayStore(view));
  const [inspector] = useState(() => createInspectorStore(view));

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if ((e.button ?? 0) !== 0) return;
      const t = e.target as Element | null;
      if (!t?.closest?.("[data-frame]") || t.closest(".ed-frame")) return;
      overlay.getState().select(null);
    };
    // Capture: before the canvas selects the frame (and before anything stops the press).
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [overlay]);

  return (
    <OverlayContext.Provider value={overlay}>
      <InspectorContext.Provider value={inspector}>{children}</InspectorContext.Provider>
    </OverlayContext.Provider>
  );
}
