/**
 * The dock fills when you write (Ink v8, the prototype's omni-open): clicking into the editor dock's composer makes the
 * bar a text bar, the tools folding away (dock-open.css). This sets `data-open` on the dock while its field has focus,
 * and keeps it while focus stays anywhere in the dock (the ×3, the scope, send), as the prototype keeps its omnibar
 * open until you click outside it. It clears when focus leaves the dock; a field that still holds text keeps the bar
 * open by itself (`:placeholder-shown`, in the CSS), so it folds back once you leave it empty.
 *
 * Only the field opens it, never a button: a control that moved under the pointer between press and release would
 * lose its click.
 */
import { type RefObject, useEffect } from "react";

/** The composer's text field in a dock. */
export const DOCK_FIELD = ".ip-dockbar .ip-composer-card .ip-input";

export function useDockOpen(dockRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const dock = dockRef.current;
    if (!dock) return;
    // A press inside the dock never closes it, even where a button takes no focus (Safari): the press's own focus
    // change is not leaving. A press outside it does.
    let pressing = false;
    const close = () => dock.removeAttribute("data-open");
    const onFocusIn = (e: FocusEvent) => {
      if (e.target instanceof Element && e.target.matches(DOCK_FIELD)) dock.setAttribute("data-open", "");
    };
    const onFocusOut = (e: FocusEvent) => {
      const next = e.relatedTarget;
      if ((next instanceof Node && dock.contains(next)) || pressing) return;
      close();
    };
    const onPress = (e: PointerEvent) => {
      pressing = e.target instanceof Node && dock.contains(e.target);
      if (!pressing && !dock.contains(document.activeElement)) close();
    };
    const onRelease = () => {
      pressing = false;
    };
    // Sending, or Esc, folds it back as the prototype does; the field then empties (or you leave it), and typing
    // again opens it (its text, in the CSS).
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    dock.addEventListener("focusin", onFocusIn);
    dock.addEventListener("focusout", onFocusOut);
    dock.addEventListener("submit", close);
    dock.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPress, true);
    document.addEventListener("pointerup", onRelease, true);
    document.addEventListener("pointercancel", onRelease, true);
    return () => {
      dock.removeEventListener("focusin", onFocusIn);
      dock.removeEventListener("focusout", onFocusOut);
      dock.removeEventListener("submit", close);
      dock.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPress, true);
      document.removeEventListener("pointerup", onRelease, true);
      document.removeEventListener("pointercancel", onRelease, true);
      close();
    };
  }, [dockRef]);
}
