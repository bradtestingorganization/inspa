/**
 * The whole-canvas fidelity dial (FR-18; master doc › E15: "Per frame, or the whole canvas"). A `.v-seg` radio group
 * in the navigator island, next to the zoom: the master doc doesn't place it, and the navigator is where the other
 * view-only controls of the whole canvas live (zoom, fit, minimap). It sets the canvas level in `frames/fidelity.ts`
 * and tells the host (`setCanvasFidelity`), which draws it into every frame without a level of its own.
 */
import { FIDELITIES, FIDELITY_ARIA_SHORTCUT, FIDELITY_LABELS, fidelityForKey, type Fidelity } from "@inspa/kit/fidelity";
import { tip } from "../surfaces/tips.js";
import { useFrameCommands } from "./facts.js";
import { canvasFidelity, useCanvasFidelity } from "./fidelity.js";

export function CanvasDial() {
  const level = useCanvasFidelity();
  const commands = useFrameCommands();
  if (!commands.setCanvasFidelity) return null;
  const pick = (l: Fidelity) => {
    canvasFidelity.getState().set(l);
    commands.setCanvasFidelity?.(l);
  };
  return (
    <span
      className="v-seg"
      role="radiogroup"
      aria-label="Fidelity of the whole canvas"
      aria-keyshortcuts={FIDELITY_ARIA_SHORTCUT}
      {...tip("Fidelity of the whole canvas", "⇧F")}
      data-testid="editor-canvas-dial"
    >
      {FIDELITIES.map((l) => (
        <button
          key={l}
          type="button"
          role="radio"
          aria-checked={l === level}
          tabIndex={l === level ? 0 : -1}
          data-testid={`editor-canvas-fidelity-${l}`}
          onClick={() => pick(l)}
          onKeyDown={(e) => {
            const next = fidelityForKey(e.key, level);
            if (!next) return;
            e.preventDefault();
            pick(next);
            (e.currentTarget.parentElement?.querySelector(`[data-testid="editor-canvas-fidelity-${next}"]`) as HTMLElement | null)?.focus();
          }}
        >
          {FIDELITY_LABELS[l]}
        </button>
      ))}
    </span>
  );
}
