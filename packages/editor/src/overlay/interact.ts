/**
 * Interact mode (master doc › E06 OV-14; E14 SY-1: I, V back): the frames take clicks, typing and scrolling, and a
 * quiet banner says so. Per person and per window: it is the overlay store's `interact` (selection.ts), which FR-10
 * (⌘⇧S) and the frame menu read. This file joins it to the canvas: `data-interact` on the canvas root unshields the
 * frames (overlay.css), and the banner's words.
 *
 * Focus: once a click lands in the app, the keyboard is the app's frame (another origin), so the editor no longer
 * sees V or a ⌘-click there. The in-frame overlay forwards them (#314, #912): a bare V as `inspa:key`, a ⌘-click as
 * `inspa:click` at the app's viewport point (the same px as `inspa:boxes`), which the editor hit-tests on the frame's
 * box tree (`interactMessage` says what each one does). The banner's button goes back to Select from anywhere, and a
 * click on the empty canvas gives the editor the keyboard again.
 */
import { useEffect } from "react";
import type { FrameMessage } from "./bridge.js";
import type { OverlayStore } from "./selection.js";

export const INTERACT_BANNER = "Interact · clicks go to the app · ⌘-click selects";

/** What a message from a frame does in Interact: V goes back to Select; a ⌘-click selects the deepest element at its point (⇧ adds). */
export type InteractAction = { interact: false } | { select: { x: number; y: number; add: boolean } } | null;

/** OV-14, pure: the action for a frame's forwarded key or click while Interact is on (none when it is off). */
export function interactMessage(m: FrameMessage, interact: boolean): InteractAction {
  if (!interact) return null;
  if (m.type === "inspa:key") {
    const bare = !m.meta && !m.ctrl && !m.alt && !m.shift && !m.up;
    return bare && (m.key === "v" || m.key === "V") ? { interact: false } : null;
  }
  if (m.type === "inspa:click" && (m.meta || m.ctrl)) return { select: { x: m.x, y: m.y, add: m.shift } };
  return null;
}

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
