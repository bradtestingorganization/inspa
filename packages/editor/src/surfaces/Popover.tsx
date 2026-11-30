/**
 * SF-2 Popover (master doc › E12 Surfaces): anchored to what opened it, 8 px away, 12 px radius, sh-3. Closes on Esc
 * (focus back to the opener), on a press outside, or when its anchor scrolls away. A menu or confirm opened over it
 * takes Esc first (they stop it), so Esc closes only the top surface.
 *
 * Motion (docs/polish.md, "Menus, popovers"): it scales in from .97 with a fade, from the opener's corner (the kit's
 * `[data-starting-style]` pose); `animate={false}` (a second popover while one is open) shows it at once. Reduced
 * motion is the kit's: no transition.
 *
 * Placement is measured and written outside React (no re-render on scroll or resize); the rule is `placePopover`.
 */
import { useEffect, useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { anchorGone, placePopover, type PopSide } from "./placement.js";

export interface PopoverProps {
  /** The element that opened it: where it sits, and where focus goes back on Esc. */
  anchor: () => HTMLElement | null;
  label: string;
  role: "menu" | "dialog";
  /** Off when it replaces another popover: no animation. */
  animate?: boolean;
  /** `refocus` is true for Esc (focus goes back to the anchor), false for a press outside or a lost anchor. */
  onClose: (refocus: boolean) => void;
  side?: PopSide;
  testId?: string;
  className?: string;
  /** Presses inside these elements don't close it (the islands toggle their own popovers). */
  keepOpenOn?: string;
  children: ReactNode;
}

export function Popover({ anchor, label, role, animate = true, onClose, side = "l", testId, className, keepOpenOn, children }: PopoverProps) {
  const ref = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  // Placed before it is painted, and again on resize and scroll; an anchor scrolled away (or gone) closes it. An
  // anchor that can't be measured when it opens (not laid out yet) leaves the kit's place under the islands.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = (moved: boolean) => {
      const a = anchor();
      const view = { width: window.innerWidth, height: window.innerHeight };
      const rect = a?.getBoundingClientRect() ?? null;
      if (anchorGone(rect, view)) {
        if (moved) close.current(false);
        return;
      }
      const at = placePopover(rect!, { width: el.offsetWidth, height: el.offsetHeight }, view, side);
      const parent = (el.offsetParent as HTMLElement | null)?.getBoundingClientRect() ?? { left: 0, top: 0 };
      el.style.left = `${at.left - parent.left}px`;
      el.style.top = `${at.top - parent.top}px`;
      el.style.transformOrigin = at.origin;
      if (at.above) el.dataset.above = "";
      else delete el.dataset.above;
    };
    place(false);
    const moved = () => place(true);
    window.addEventListener("resize", moved);
    // Capture: a scroll in any scroller (a panel the anchor sits in) moves the anchor.
    document.addEventListener("scroll", moved, true);
    return () => {
      window.removeEventListener("resize", moved);
      document.removeEventListener("scroll", moved, true);
    };
  }, [anchor, side]);

  // The open pose: drawn once, then let go, so the transition runs from it.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !animate) return;
    el.setAttribute("data-starting-style", "");
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => el.removeAttribute("data-starting-style"));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [animate]);

  // Esc and a press outside close it at once.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      close.current(true);
      anchor()?.focus();
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t && (ref.current?.contains(t) || anchor()?.contains(t) || (keepOpenOn && t.closest(keepOpenOn)))) return;
      close.current(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [anchor, keepOpenOn]);

  // Focus goes in, to the first thing that can act.
  useEffect(() => {
    const el = ref.current;
    const target = el?.querySelector<HTMLElement>("[data-autofocus]") ?? el?.querySelector<HTMLElement>("button:not([aria-disabled]), input, [tabindex='0']");
    (target ?? el)?.focus();
  }, []);

  const onKey = (e: KeyboardEvent) => {
    if (role !== "menu" || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
    e.preventDefault();
    const items = [...(ref.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = (at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <section
      ref={ref}
      tabIndex={-1}
      className={`e-panel ed-pop ${className ?? ""}`}
      style={{ "--e-from": "scale(0.97)" } as CSSProperties}
      role={role}
      aria-label={label}
      data-testid={testId}
      data-side={side}
      onKeyDown={onKey}
    >
      {children}
    </section>
  );
}
