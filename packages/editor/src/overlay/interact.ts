/**
 * Using the open page: with Move in hand and one page open (focused), its frame takes clicks, typing and scrolling like
 * the real app. It is the overlay store's `interact` (selection.ts), which OverlayLayer keeps in step with the tool.
 * This file joins it to the canvas: `data-interact` on the canvas root unshields the frames (overlay.css).
 *
 * Once a click lands in the app, the keyboard is the app's frame (another origin), so the editor no longer sees a
 * ⌘-click there. The in-frame overlay forwards it as `inspa:click` at the app's viewport point (the same px as
 * `inspa:boxes`), which the editor hit-tests on the frame's box tree. A click on the empty canvas gives the editor the
 * keyboard again.
 */
import { useEffect } from "react";
import type { FrameMessage } from "./bridge.js";
import type { OverlayStore } from "./selection.js";

/** The point a ⌘-click forwarded from the page in use selects at (⇧ adds), or null for any other message. */
export function interactMessage(m: FrameMessage, interact: boolean): { x: number; y: number; add: boolean } | null {
  return interact && m.type === "inspa:click" && (m.meta || m.ctrl) ? { x: m.x, y: m.y, add: m.shift } : null;
}

/** Keeps `data-interact` on `root` (the canvas) while the page is in use. */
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
