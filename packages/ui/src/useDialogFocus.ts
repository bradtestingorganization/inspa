/**
 * Keyboard and focus for a sheet (master doc › E12 Surfaces › SF-1: "Esc closes the top one and nothing else, and
 * focus returns to where it came from"; "Focus: trapped inside; returns to the button that opened it").
 *
 * - On open, focus moves into the dialog: to its `[data-autofocus]` element, else its first focusable one.
 * - Tab and Shift+Tab wrap inside it. When focus has fallen out (a button that disabled itself while focused leaves
 *   it on `<body>`), the next Tab brings it back in.
 * - Esc closes it (unless `canClose` is false, say while it is saving) and goes no further: it is taken in the capture
 *   phase and marked handled, so the editor's own Esc (clear the selection, leave the canvas) never also runs.
 * - On close, focus returns to `returnTo` (the button that opened it), else to what had focus when it opened, if that
 *   is still on the page.
 */
import { type RefObject, useEffect, useRef } from "react";

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type=hidden])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]",
  "[contenteditable=true]",
].join(",");

/** The dialog's Tab stops, in order, read now (rows come and go, buttons enable and disable). No layout check: jsdom has none. */
export function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.tabIndex >= 0 && !el.closest("[inert],[hidden]"));
}

/**
 * What a dialog opened from here should give focus back to: the trigger of the menu it was picked from (call it from
 * the item's click, while that menu is still open), else the focused element. A pointer click on a menu item often
 * leaves focus elsewhere (on the canvas, or anywhere in WebKit, where clicks never focus buttons), so an open menu's
 * trigger wins over it.
 */
export function dialogOpener(active: Element | null = typeof document === "undefined" ? null : document.activeElement): HTMLElement | null {
  const el = active instanceof HTMLElement && active !== document.body ? active : null;
  const fromItem = el?.closest(".ip-menu")?.querySelector<HTMLElement>(".ip-menu-trigger");
  if (fromItem) return fromItem;
  const openMenu = typeof document === "undefined" ? null : document.querySelector<HTMLElement>(".ip-menu[data-open] .ip-menu-trigger");
  return openMenu ?? el;
}

export interface DialogFocusOptions {
  onClose: () => void;
  /** False while Esc must not close it (say, while it saves); Esc still goes no further. */
  canClose?: boolean;
  /** Where focus goes back to on close; by default what had focus when the dialog opened. */
  returnTo?: HTMLElement | null;
}

export function useDialogFocus(ref: RefObject<HTMLElement | null>, { onClose, canClose = true, returnTo }: DialogFocusOptions): void {
  const live = useRef({ onClose, canClose });
  live.current = { onClose, canClose };

  useEffect(() => {
    const opener = returnTo ?? dialogOpener();
    const root = ref.current;
    if (root && !root.contains(document.activeElement)) (root.querySelector<HTMLElement>("[data-autofocus]") ?? focusables(root)[0] ?? root).focus();

    const onKey = (e: KeyboardEvent) => {
      const dialog = ref.current;
      if (!dialog) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (live.current.canClose) live.current.onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const stops = focusables(dialog);
      if (!stops.length) {
        e.preventDefault();
        dialog.focus();
        return;
      }
      const first = stops[0]!;
      const last = stops[stops.length - 1]!;
      const at = document.activeElement;
      const inside = at instanceof HTMLElement && dialog.contains(at) && at !== dialog;
      if (!inside) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && at === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (opener?.isConnected) opener.focus();
    };
    // Once per open: the latest onClose and canClose are read through `live`.
  }, []);
}
