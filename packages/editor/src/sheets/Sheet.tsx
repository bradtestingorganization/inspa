/**
 * The sheet (master doc › E12 Surfaces, SF-1): the one modal surface for big tasks, on the kit's .e-scrim and
 * .e-sheet (@inspa/kit/islands.css). One anatomy in three sizes: a 56 px header (title, a one-line subtitle, Close), a
 * body that scrolls, an optional footer with the primary action on the right. Medium is 720 px wide and at most 80% of
 * the window tall, Large stands 48 px from every edge, Full is the whole window (the islands stay above it).
 *
 * Motion (master doc › V3-01 Motion): every sheet enters on the kit's liquid glide and leaves on the 120 ms fade
 * (the liquid recipes, which own data-state and data-motion; V3-11 MO-SF-11: it grows from the button that opened it); closing takes no input meanwhile. Esc is never delayed: focus
 * goes back to the opener at once and the fade only plays out. The scrim keeps the kit's starting/ending pose fade.
 * Reduced motion turns the glide into the fade and keeps the exit fade. `liquid={false}` keeps the old CSS pose (no sheet uses it today).
 * Focus is trapped inside while it is open.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { dur, liquid as liquidRecipes } from "@inspa/kit/motion";

export type SheetSize = "md" | "lg" | "full";

/** How long a closing surface stays: its fade, and a frame more. */
export const SHEET_CLOSE_MS = dur.fade + 20;

export interface SheetProps {
  size: SheetSize;
  title: string;
  subtitle?: string;
  /** Close, Esc and a press on the scrim. */
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
  testId?: string;
  /** Set while the sheet plays its closing fade: it takes no input. */
  closing?: boolean;
  /** Controls in the header between the title and Close (History's filters and search). */
  tools?: ReactNode;
  /** Asked first on Esc: true when the sheet went back one level itself (an open change goes back to its list). */
  onEscape?: () => boolean;
  /**
   * The sheet itself enters and exits on the kit's liquid recipes (V3-01 Motion: glide in, the 120 ms fade out), which
   * own its data-state and data-motion, instead of the starting/ending pose. The scrim keeps its fade. On by default.
   */
  liquid?: boolean;
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Sheet({ size, title, subtitle, onClose, footer, children, testId, closing, tools, onEscape, liquid = true }: SheetProps) {
  const ref = useRef<HTMLDivElement>(null);
  // V3-11 MO-SF-11: a sheet grows from the button that opened it (the control focused when it mounts, if it is on
  // screen and outside the sheet): liquid.morph from that button's rect, its 20 px corners kept by the clip. Opened by
  // a key, it enters on glide. It leaves on the 120 ms fade either way.
  const [opener] = useState(() => {
    const a = typeof document === "undefined" ? null : document.activeElement;
    if (!(a instanceof HTMLElement) || a === document.body) return null;
    const r = a.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
  });
  const entered = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!liquid || !el) return;
    if (closing) {
      if (entered.current) void liquidRecipes.exit(el, { remove: false });
      return;
    }
    entered.current = true;
    if (opener) void liquidRecipes.morph(el, opener, { spring: "glide", radius: 20 });
    else void liquidRecipes.enter(el, { spring: "glide" });
  }, [liquid, closing, opener]);
  const [starting, setStarting] = useState(true);
  const titleId = `${testId ?? "sheet"}-title`;

  useLayoutEffect(() => {
    // Drawn once in the starting pose, then let go so the transition runs.
    const id = requestAnimationFrame(() => requestAnimationFrame(() => setStarting(false)));
    return () => cancelAnimationFrame(id);
  }, []);

  useEffect(() => {
    // Focus moves inside: the first control in the body, else Close.
    const el = ref.current;
    if (!el) return;
    const first = el.querySelector<HTMLElement>(".e-sheet-b " + FOCUSABLE.split(", ").join(", .e-sheet-b ")) ?? el.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();
  }, []);

  useEffect(() => {
    if (closing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // A field or surface above the sheet (e.g. confirm alertdialog, context menu) takes Esc itself. Ignore closing ones.
        if (document.querySelector('[role="alertdialog"]:not([inert]), [data-surface="dialog"]:not([inert]), [role="menu"]:not([inert])')) return;
        if (e.target instanceof Element && e.target.closest("[data-keeps-esc]")) return;
        e.preventDefault();
        e.stopPropagation();
        if (onEscape?.()) return;
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const el = ref.current;
      if (!el) return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((n) => !n.hasAttribute("aria-hidden"));
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (!el.contains(active)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose, onEscape, closing]);

  const pose = starting ? { "data-starting-style": "" } : closing ? { "data-ending-style": "" } : {};
  return (
    <div className="ed-sheet-layer" data-size={size} inert={closing || undefined}>
      {size !== "full" ? (
        <div className="e-scrim" {...pose} onPointerDown={closing ? undefined : onClose} data-testid={testId ? `${testId}-scrim` : undefined} />
      ) : null}
      <div
        ref={ref}
        className={`e-sheet e-sheet--${size}`}
        role="dialog"
        data-surface="sheet"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid={testId}
        {...(liquid ? {} : pose)}
      >
        <header className="e-sheet-h">
          <div className="t">
            <h2 id={titleId}>{title}</h2>
            {subtitle ? <span className="sub">{subtitle}</span> : null}
          </div>
          {tools}
          <button
            type="button"
            className="ed-sheet-x ed-press"
            aria-label="Close"
            title="Close · Esc"
            onClick={onClose}
            data-testid={testId ? `${testId}-close` : undefined}
          >
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" />
            </svg>
          </button>
        </header>
        <div className="e-sheet-b">{children}</div>
        {footer ? <footer className="e-sheet-f">{footer}</footer> : null}
      </div>
    </div>
  );
}

/**
 * Keeps a sheet (or a menu) on screen through its closing fade: `open` false sets `closing` for SHEET_CLOSE_MS, then
 * unmounts it. Reduced motion keeps the fade too (V3-01 M8: every movement becomes the 120 ms fade, and the exit is
 * already one), so nothing blinks out. Returns what to render, or null.
 */
export function usePresence<T>(value: T | null): { shown: T | null; closing: boolean } {
  const [shown, setShown] = useState<T | null>(value);
  useEffect(() => {
    if (value !== null) {
      setShown(value);
      return;
    }
    const t = setTimeout(() => setShown(null), SHEET_CLOSE_MS);
    return () => clearTimeout(t);
  }, [value]);
  return { shown: value ?? shown, closing: value === null && shown !== null };
}
