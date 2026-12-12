/**
 * OV-10's keys (master doc › E14 SY-1): ↵ enters the selected component instance, Esc leaves it. It listens in the
 * capture phase so it runs before #487's ↵-to-the-child and the canvas's Esc, and it calls `preventDefault` only when
 * it acts (↵ on an instance, Esc while inside), so those keep working everywhere else.
 *
 * Keys follow focus (master doc › V3-04 › Keys, #1333): on chrome, ↵ belongs to the focused control, so ↵ enters only
 * when the canvas has the keys (`canvasHasKeys`, the same test as ↵-to-the-child). Neither key is taken inside the
 * selection bar: its ↵ presses the focused control, and its Esc is the bar's (rung 1 closes its open menu, then Esc
 * leaves the bar for the canvas), so one press takes one rung.
 */
import { useEffect } from "react";
import { isTextField } from "../keys.js";
import { type BoundaryStore, canEnter } from "./boundary-geometry.js";
import type { OverlayStore } from "./selection.js";
import { canvasHasKeys } from "./useOverlayKeys.js";

/** What one key press does to the boundary: enter, leave, or nothing. Pure, so it is tested without a DOM. */
export function boundaryKey(
  e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "defaultPrevented" | "isComposing">,
  overlay: OverlayStore,
  boundary: BoundaryStore,
  simple: boolean,
): "enter" | "leave" | null {
  if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return null;
  const sel = overlay.getState().selection;
  const inside = boundary.getState().inside;
  if (e.key === "Escape") return inside ? "leave" : null;
  if (e.key !== "Enter" || e.shiftKey || sel.length !== 1) return null;
  const first = sel[0];
  if (!canEnter(first, simple)) return null;
  if (inside && inside.frameId === first.frameId && inside.src === first.src && inside.nth === first.nth) return null;
  return "enter";
}

export function useBoundaryKeys(overlay: OverlayStore, boundary: BoundaryStore, simple: boolean): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTextField(e.target)) return;
      if (e.target instanceof Element && e.target.closest('[role="menu"], [role="dialog"], [role="alertdialog"], .ed-pop, .e-sheet, .ed-sbar')) return;
      if (e.key === "Enter" && !canvasHasKeys(e.target)) return;
      const act = boundaryKey(e, overlay, boundary, simple);
      if (!act) return;
      e.preventDefault();
      if (act === "leave") {
        // Esc leaves the boundary only: the selection and the frame stay.
        e.stopPropagation();
        boundary.getState().leave();
      } else boundary.getState().enter(overlay.getState().selection[0]!);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [overlay, boundary, simple]);
}
