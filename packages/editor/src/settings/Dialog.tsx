/** A dialog of Home and Settings: the browser's own, so focus stays in it, Esc closes it and what is behind it waits. */
import { useLayoutEffect, useRef, type ReactNode } from "react";

/** When the last dialog closed: one that takes its place keeps what is behind it dimmed. */
let closed = -Infinity;

export function Dialog({
  label,
  top,
  width,
  hidden = false,
  onClose,
  testId,
  className,
  children,
}: {
  label: string;
  top: number;
  width: number;
  /** Out of sight, with what is in it still at work. */
  hidden?: boolean;
  /** Esc. */
  onClose: () => void;
  testId: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    if (hidden) return;
    el.toggleAttribute("data-swap", performance.now() - closed < 50);
    // jsdom has no showModal.
    if (typeof el.showModal === "function") el.showModal();
    else el.setAttribute("open", "");
    return () => {
      closed = performance.now();
      if (typeof el.showModal === "function") el.close();
      else el.removeAttribute("open");
    };
  }, [hidden]);
  return (
    <dialog
      ref={ref}
      className={className ? `st-dlg ${className}` : "st-dlg"}
      style={{ top, width, maxHeight: `calc(100vh - ${top + 24}px)` }}
      aria-label={label}
      data-testid={testId}
      onCancel={(e) => {
        // Another dialog opened over this one, or a file picker left without a file.
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        onClose();
      }}
      // The editor's shortcuts are not for what is typed here.
      onKeyDown={(e) => e.stopPropagation()}
    >
      {children}
    </dialog>
  );
}

export const CloseIcon = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

export const CheckIcon = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3.5 8.5l3 3 6-7" />
  </svg>
);

/** One choice of a few, as a row of buttons. */
export function Segments<T extends string>({
  label,
  value,
  choices,
  onChange,
}: {
  label: string;
  value: T;
  choices: ReadonlyArray<{ id: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="st-seg" role="group" aria-label={label}>
      {choices.map((c) => (
        <button key={c.id} type="button" aria-pressed={c.id === value} onClick={() => onChange(c.id)}>
          {c.label}
        </button>
      ))}
    </div>
  );
}
