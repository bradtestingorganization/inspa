/**
 * SF-2 Popover (master doc › E12 Surfaces): anchored to what opened it, 8 px away, 12 px radius, sh-3. Closes on Esc
 * (focus back to the opener), on a press outside, or when its anchor scrolls away. A menu or confirm opened over it
 * takes Esc first (they stop it), so Esc closes only the top surface.
 *
 * Motion (docs/polish.md, "Menus, popovers"): it scales in from .97 with a fade, from the opener's corner (the kit's
 * `[data-starting-style]` pose); `animate={false}` (a second popover while one is open) shows it at once. Reduced
 * motion is the kit's: no transition.
 *
 * With `liquid` (V3-01 Motion; V3-05 MO-ISL-9, 10, 11): it grows from its button on the glide spring (liquid.enter,
 * which owns data-state and data-motion; the kit's CSS transition and starting pose are off for it), and while
 * `closing` it leaves on the 120 ms fade toward the button, inert, until the caller unmounts it. A liquid menu has ONE
 * highlight pill (`[data-glide=menu-hover]`) that glides to the row under the pointer or focus (M7); its rows have no
 * hover fill of their own.
 *
 * Placement is measured and written outside React (no re-render on scroll or resize); the rule is `placePopover`.
 */
import { useEffect, useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { useLiquid } from "../useLiquid.js";
import { anchorGone, placePopover, POP_GAP, type PopSide } from "./placement.js";
import { typeAhead } from "./menu.js";
import { useGlidePill } from "./useGlidePill.js";

/** The rows a menu's arrow keys walk and its highlight pill glides to. */
export const MENU_ROWS = "[role=menuitem], [role=menuitemradio], [role=menuitemcheckbox]";
/** The ref a popover off liquid hands the liquid hooks: nothing to move. */
const NONE = { current: null };

export interface PopoverProps {
  /** The element that opened it: where it sits, and where focus goes back on Esc. */
  anchor: () => HTMLElement | null;
  /**
   * The element whose left and right edges it lines up with, when not the anchor's: V3-05's zoom menu opens 6 px
   * below the zoom % button with its right edge on the share island's (Anatomy, "right edges for the share island").
   */
  alignTo?: () => HTMLElement | null;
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
  /** Px between the opener and the popover (8 by default; V3-05's island menus open 6 px below their button). */
  gap?: number;
  /** On the liquid recipes (enter on glide, exit on the fade), with a gliding highlight pill when it is a menu. */
  liquid?: boolean;
  /** Leaving (liquid only): the exit fade runs, it takes no input, and the caller unmounts it after it. */
  closing?: boolean;
  children: ReactNode;
}

export function Popover({
  anchor,
  alignTo,
  label,
  role,
  animate = true,
  onClose,
  side = "l",
  testId,
  className,
  keepOpenOn,
  gap = POP_GAP,
  liquid = false,
  closing = false,
  children,
}: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  const arrowRef = useRef<HTMLSpanElement>(null);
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
      const own = a?.getBoundingClientRect() ?? null;
      if (anchorGone(own, view)) {
        if (moved) close.current(false);
        return;
      }
      const edge = alignTo?.()?.getBoundingClientRect();
      const rect = edge && edge.width > 0 ? { left: edge.left, width: edge.width, top: own!.top, height: own!.height } : own!;
      const at = placePopover(rect, { width: el.offsetWidth, height: el.offsetHeight }, view, side, gap);
      const parent = (el.offsetParent as HTMLElement | null)?.getBoundingClientRect() ?? { left: 0, top: 0 };
      el.style.left = `${at.left - parent.left}px`;
      el.style.top = `${at.top - parent.top}px`;
      el.style.transformOrigin = at.origin;
      if (at.above) el.dataset.above = "";
      else delete el.dataset.above;
      const ar = arrowRef.current;
      if (ar) {
        ar.dataset.edge = at.arrow.edge;
        if (at.arrow.edge === "top" || at.arrow.edge === "bottom") {
          ar.style.left = `${at.arrow.offset}px`;
          ar.style.top = "";
        } else {
          ar.style.top = `${at.arrow.offset}px`;
          ar.style.left = "";
        }
      }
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
  }, [anchor, alignTo, side, gap]);

  // Liquid: it grows from the corner placement set (its transform-origin), and fades out toward it while closing.
  useLiquid(liquid ? ref : NONE, closing, { spring: "glide" });
  useGlidePill(ref, liquid && role === "menu" ? pill : NONE, MENU_ROWS);

  // The open pose: drawn once, then let go, so the transition runs from it.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !animate || liquid) return;
    el.setAttribute("data-starting-style", "");
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => el.removeAttribute("data-starting-style"));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [animate, liquid]);

  // Esc and a press outside close it at once (a leaving one hears neither).
  useEffect(() => {
    if (closing) return;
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
  }, [anchor, keepOpenOn, closing]);

  // Focus goes in, to the first thing that can act.
  useEffect(() => {
    const el = ref.current;
    const target =
      el?.querySelector<HTMLElement>("[data-autofocus]") ?? el?.querySelector<HTMLElement>("button:not([aria-disabled]):not(:disabled), input, [tabindex='0']");
    (target ?? el)?.focus();
  }, []);

  // Arrows walk the rows (wrapping), Home and End go to the ends; rows that can't act are skipped. Letters type ahead
  // (V3-11 SF-2: the first row starting with what was typed in the last 500 ms).
  const typed = useRef({ buffer: "", at: 0 });
  const onKey = (e: KeyboardEvent) => {
    if (role !== "menu") return;
    const items = [...(ref.current?.querySelectorAll<HTMLElement>(MENU_ROWS) ?? [])].filter((i) => !i.matches("[aria-disabled=true], :disabled"));
    if (!items.length) return;
    if (e.key.length === 1 && /\S/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const from = items.indexOf(document.activeElement as HTMLElement);
      const labels = items.map((i) => (i.querySelector(".ed-li-t")?.textContent ?? i.textContent ?? "").trim());
      const next = typeAhead(labels, typed.current, e.key, performance.now(), from);
      typed.current = { buffer: next.buffer, at: next.at };
      e.preventDefault();
      items[next.index]?.focus();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <div
      ref={ref}
      tabIndex={-1}
      className={`e-panel ed-pop ${liquid ? "ed-pop--liquid " : ""}${className ?? ""}`}
      style={liquid ? undefined : ({ "--e-from": "scale(0.97)" } as CSSProperties)}
      role={role}
      aria-label={label}
      data-testid={testId}
      data-side={side}
      data-surface={role === "menu" ? "menu" : "popover"}
      inert={closing || undefined}
      onKeyDown={onKey}
    >
      {liquid && role === "menu" ? <span ref={pill} className="ed-menu-hl" data-glide="menu-hover" aria-hidden="true" /> : null}
      {role === "dialog" ? <span ref={arrowRef} className="ed-pop-arrow" data-testid="editor-popover-arrow" aria-hidden="true" /> : null}
      {children}
    </div>
  );
}
