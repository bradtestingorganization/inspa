/**
 * IN-4 Applies to (#547, master doc › E09 Inspector): the kit's `.v-iseg` segmented control at the top of a component
 * instance's Design tab. This one · Like this · Component, each with its count when known (./appliesToModel.ts).
 *
 * It is a radio group: one tab stop, ← → move and pick, a click picks. A segment that can't be picked now stays in
 * place, aria-disabled, with a tooltip that says why (like every command the host doesn't have yet). Picking Component
 * shows Used on at once: Used on's outlines follow the choice (Inspector.tsx passes `appliesTarget` to it).
 */
import { useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { AppliesOption, AppliesTo as Choice } from "./appliesToModel.js";
import { SegThumb, useSegThumb } from "./segThumb.js";

export interface AppliesToProps {
  options: readonly AppliesOption[];
  value: Choice;
  onChange: (next: Choice) => void;
}

export function AppliesTo({ options, value, onChange }: AppliesToProps) {
  const enabled = options.filter((o) => !o.disabled);
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const i = enabled.findIndex((o) => o.id === value);
    const next = enabled[(i + (e.key === "ArrowRight" ? 1 : -1) + enabled.length) % enabled.length];
    if (!next || next.id === value) return;
    onChange(next.id);
    e.currentTarget.querySelector<HTMLElement>(`[data-applies="${next.id}"]`)?.focus();
  };
  const track = useRef<HTMLDivElement>(null);
  // MO-INS-5: one thumb glides to the scope picked.
  useSegThumb(track, value);
  return (
    <div className="v-sec ed-applies" data-testid="editor-inspector-applies">
      <span className="v-sh" aria-hidden="true">
        Applies to
      </span>
      <div ref={track} className="v-iseg ed-seg" role="radiogroup" aria-label="Applies to" onKeyDown={onKey}>
        <SegThumb />
        {options.map((o) => {
          const on = o.id === value;
          return (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={on}
              aria-disabled={o.disabled ? true : undefined}
              tabIndex={on ? 0 : -1}
              title={o.disabled}
              data-applies={o.id}
              data-testid={`editor-applies-${o.id}`}
              onClick={o.disabled || on ? undefined : () => onChange(o.id)}
            >
              {o.label}
              {o.count !== undefined && <span className="c">{o.count}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
