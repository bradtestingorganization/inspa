/**
 * Replay an enter or exit animation (MO-3, #1753): `inspa:motion-replay` names an element as `inspa:force-state`
 * does and plays its animation again on the live page. Nothing is written and nothing the app holds changes for
 * good: the element is back as it was when the replay ends.
 *
 * - Enter: the element is hidden (`display: none`, inline, `!important`) for one style flush and shown again, so the
 *   browser starts its animation (or `@starting-style`) over.
 * - Exit: it is hidden the way CSS hides it (a `<dialog>` closes, a popover hides, `data-state` says
 *   closed, the class the app hides it with or `hidden` is set), and shown again after `ms`.
 */
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";
import { findForInspect } from "../selection-key.js";

/** Hide `el` for one style flush and restore its inline display, so `@starting-style` plays. */
export function replayEnter(el: HTMLElement, win: Window): void {
  const prev = el.style.getPropertyValue("display");
  const prio = el.style.getPropertyPriority("display");
  el.style.setProperty("display", "none", "important");
  void win.getComputedStyle(el).display; // flush: the element is now display:none
  if (prev) el.style.setProperty("display", prev, prio);
  else el.style.removeProperty("display");
}

/** Hide `el` the way CSS hides it; returns how to show it again, or null when nothing CSS can see hides it. */
export function hideForExit(el: HTMLElement, hiddenClass?: string): (() => void) | null {
  if (el.tagName === "DIALOG") {
    const d = el as HTMLDialogElement;
    if (!d.open) return null;
    const modal = d.matches(":modal");
    d.close();
    return () => {
      if (d.open) return;
      if (modal) d.showModal();
      else d.show();
    };
  }
  if (el.hasAttribute("popover") && typeof el.hidePopover === "function") {
    if (!el.matches(":popover-open")) return null;
    el.hidePopover();
    return () => el.showPopover();
  }
  // Radix and the like mark what they close, and remove it once it has left.
  const state = el.dataset.state;
  if (state === "open") {
    el.dataset.state = "closed";
    return () => {
      el.dataset.state = state;
    };
  }
  if (hiddenClass) {
    if (el.classList.contains(hiddenClass)) return null;
    el.classList.add(hiddenClass);
    return () => el.classList.remove(hiddenClass);
  }
  if (!el.hidden) {
    el.hidden = true;
    return () => {
      el.hidden = false;
    };
  }
  return null;
}

export function installMotionReplay({ win, doc }: OverlayContext): OverlayFeature {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  return {
    onMessage: {
      "inspa:motion-replay": (data) => {
        if (typeof data.src !== "string" || !data.src) return;
        const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
        const el = findForInspect(doc, {
          src: data.src,
          ...(str(data.usage) ? { usage: str(data.usage) } : {}),
          ...(str(data.component) ? { component: str(data.component) } : {}),
          ...(str(data.tag) ? { tag: str(data.tag) } : {}),
          ...(typeof data.nth === "number" ? { nth: data.nth } : {}),
        });
        // An element from the app's own window (the overlay may run in a frame), with inline styles to set.
        if (!el || !("style" in el) || typeof (el as HTMLElement).style?.setProperty !== "function") return;
        const h = el as HTMLElement;
        if (data.which === "enter") return replayEnter(h, win);
        const show = hideForExit(h, str(data.hiddenClass));
        if (!show) return;
        const ms = typeof data.ms === "number" && Number.isFinite(data.ms) ? Math.min(Math.max(data.ms, 0), 10_000) : 400;
        const t = setTimeout(() => {
          timers.delete(t);
          // Back as it was, then the enter plays too.
          show();
        }, ms + 40);
        timers.add(t);
      },
    },
    dispose() {
      for (const t of timers) clearTimeout(t);
      timers.clear();
    },
  };
}
