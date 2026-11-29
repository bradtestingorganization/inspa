/**
 * Interact mode (master doc › E06 OV-14; E14 SY-1: I, V back): the frames take clicks, typing and scrolling, and a
 * quiet banner says so. Per person and per window: it is the overlay store's `interact` (selection.ts), which FR-10
 * (⌘⇧S) and the frame menu read. This file joins it to the canvas: `data-interact` on the canvas root unshields the
 * frames (overlay.css), and the banner's words.
 *
 * Focus: once a click lands in the app, the keyboard is the app's frame (another origin), so the editor no longer
 * sees V or a ⌘-click there until the in-frame overlay forwards them (#314). The banner's button goes back to Select
 * from anywhere, and a click on the empty canvas gives the editor the keyboard again.
 */
import { useEffect } from "react";
import type { OverlayStore } from "./selection.js";

export const INTERACT_BANNER = "Interact · clicks go to the app · ⌘-click selects";

/** Keeps `data-interact` on `root` (the canvas) while Interact is on. */
export function useInteractAttr(store: OverlayStore, root: () => HTMLElement | null | undefined): void {
  useEffect(() => {
    const write = (on: boolean) => {
      const el = root();
      if (!el) return;
      if (on) el.dataset.interact = "";
      else delete el.dataset.interact;
    };
    write(store.getState().interact);
    const off = store.subscribe((s, prev) => {
      if (s.interact !== prev.interact) write(s.interact);
    });
    return () => {
      off();
      write(false);
    };
  }, [store, root]);
}
