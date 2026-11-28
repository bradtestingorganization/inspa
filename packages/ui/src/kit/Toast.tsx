/**
 * Kit Toast (#221): the master doc's `i-toast` (Design system › Components › Toasts and progress; Polish › Motion spec
 * › Toasts). It says what happened, past tense with no full stop ("Option B applied", "Maya joined the session"), so a
 * message that ends in a full stop throws. `ink` (the default) is the ink toast with an inline small action (Undo);
 * `paper` sits on paper with sh-2 and, with `live`, the --live dot of a teammate (Follow). 38 px tall, 8 px radius.
 *
 * role="status", so screen readers hear it without it taking focus. It rises 12 px and fades in over --dur-3 with
 * --ease-out (motion.css), and is still under reduced motion. Its timer pauses while the pointer is over it or focus
 * is inside it, and runs on from where it stopped. Put toasts in a ToastRegion: the region sits bottom left above
 * the omnibar's resting line, so a toast never covers the omnibar.
 */
import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "./Button.js";
import { textOf } from "./Badge.js";

export type ToastTone = "ink" | "paper";

export interface ToastAction {
  /** A verb: Undo, Follow, Compare in flow. */
  label: string;
  onAction: () => void;
}

export interface ToastProps {
  tone?: ToastTone;
  /** The --live dot before the message (a teammate is here). */
  live?: boolean;
  /** What happened, past tense, no full stop. */
  children: ReactNode;
  action?: ToastAction;
  /** How long it stays, in ms; 0 keeps it until it is dismissed. */
  duration?: number;
  /** Called when the timer runs out, and after the action runs. */
  onDismiss?: () => void;
  className?: string;
}

export const TOAST_DURATION = 5000;

export function Toast({ tone = "ink", live = false, children, action, duration = TOAST_DURATION, onDismiss, className }: ToastProps) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const timer = useRef<{ id: ReturnType<typeof setTimeout> | null; left: number; since: number; hover: boolean; focus: boolean }>({
    id: null,
    left: duration,
    since: 0,
    hover: false,
    focus: false,
  });

  const start = () => {
    const t = timer.current;
    if (t.id !== null || t.left <= 0 || duration <= 0) return;
    t.since = Date.now();
    t.id = setTimeout(() => {
      t.id = null;
      t.left = 0;
      dismiss.current?.();
    }, t.left);
  };
  const pause = () => {
    const t = timer.current;
    if (t.id === null) return;
    clearTimeout(t.id);
    t.id = null;
    t.left = Math.max(0, t.left - (Date.now() - t.since));
  };
  const resumeIfFree = () => {
    if (!timer.current.hover && !timer.current.focus) start();
  };

  useEffect(() => {
    const t = timer.current;
    t.left = duration;
    start();
    return () => {
      if (t.id !== null) clearTimeout(t.id);
      t.id = null;
    };
    // The timer restarts only when the duration changes; hover and focus pause it in place.
  }, [duration]);

  const text = textOf(children).trim();
  if (!text) throw new Error("Toast needs a message: say what happened.");
  if (/[^.]\.$/.test(text) || text === ".") throw new Error(`Toast copy is past tense with no full stop: "${text}"`);

  return (
    <div
      role="status"
      className={["ip-kit-toast", `ip-kit-toast--${tone}`, className].filter(Boolean).join(" ")}
      onPointerEnter={() => {
        timer.current.hover = true;
        pause();
      }}
      onPointerLeave={() => {
        timer.current.hover = false;
        resumeIfFree();
      }}
      onFocus={() => {
        timer.current.focus = true;
        pause();
      }}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        timer.current.focus = false;
        resumeIfFree();
      }}
    >
      {live ? <span className="ip-kit-dot ip-kit-toast-live" aria-hidden="true" /> : null}
      <span className="ip-kit-toast-text">{children}</span>
      {action ? (
        <Button
          size="sm"
          onClick={() => {
            action.onAction();
            pause();
            timer.current.left = 0;
            dismiss.current?.();
          }}
        >
          {action.label}
        </Button>
      ) : null}
    </div>
  );
}

export interface ToastRegionProps {
  children?: ReactNode;
  className?: string;
}

/** Where toasts stack: bottom left of its positioned parent, above the omnibar's resting line, newest last. */
export function ToastRegion({ children, className }: ToastRegionProps) {
  return <div className={["ip-kit-toasts", className].filter(Boolean).join(" ")}>{children}</div>;
}
