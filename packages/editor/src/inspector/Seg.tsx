/** A row of choices where one is picked: a radio group with the panel's gliding thumb. ← → move and pick. */
import { useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { SegThumb, useSegThumb } from "./segThumb.js";
import { tip } from "../surfaces/tips.js";

export interface SegOption<T extends string> {
  id: T;
  label: string;
  /** Drawn in place of the label, which then names it for a screen reader. */
  icon?: ReactNode;
}

export function Seg<T extends string>({
  label,
  options,
  value,
  onChange,
  testId,
  disabled,
  className,
}: {
  label: string;
  options: readonly SegOption<T>[];
  /** Null: none of them (the code has another value, or the things picked differ). */
  value: T | null;
  onChange: (next: T) => void;
  testId?: string;
  disabled?: boolean;
  className?: string;
}) {
  const track = useRef<HTMLDivElement>(null);
  useSegThumb(track, value);
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step || disabled) return;
    e.preventDefault();
    const i = options.findIndex((o) => o.id === value);
    const next = options[i < 0 ? 0 : (i + step + options.length) % options.length]!;
    onChange(next.id);
    e.currentTarget.querySelector<HTMLElement>(`[data-id="${next.id}"]`)?.focus();
  };
  return (
    <div
      ref={track}
      className={className ? `v-iseg ed-seg ${className}` : "v-iseg ed-seg"}
      role="radiogroup"
      aria-label={label}
      data-testid={testId}
      onKeyDown={onKey}
    >
      <SegThumb />
      {options.map((o, i) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={o.id === value}
          aria-label={o.icon ? o.label : undefined}
          {...(o.icon ? tip(o.label) : {})}
          disabled={disabled}
          tabIndex={o.id === value || (value === null && i === 0) ? 0 : -1}
          data-id={o.id}
          data-testid={testId && `${testId}-${o.id}`}
          onClick={() => o.id !== value && onChange(o.id)}
        >
          {o.icon ?? o.label}
        </button>
      ))}
    </div>
  );
}
