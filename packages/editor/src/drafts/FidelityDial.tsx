/**
 * The fidelity dial (FR-18; master doc › E15): Lo-fi, Mid or Real for a frame, a view only (the code never changes).
 * The dial sits in a draft's or explore draft's header, and in any frame set off Real; ⇧F cycles the selected frames
 * (Lo-fi → Mid → Real) and so does the frame menu's Fidelity row. The levels and the cycle are @inspa/kit/fidelity's.
 * The host draws the level into the frame (`setFidelity`, through the overlay's `inspa:fidelity`).
 */
import { FIDELITIES, FIDELITY_ARIA_SHORTCUT, FIDELITY_LABELS, fidelityForKey, isFidelityShortcut } from "@inspa/kit/fidelity";
import { useEffect } from "react";
import type { Frame } from "../doc.js";
import { useFrameCommands, useFrameFacts, useFramesStore } from "../frames/facts.js";
import { canvasFidelity, cycleFidelity, shownFidelity, useCanvasFidelity } from "../frames/fidelity.js";
import { registerFrameChip, type FrameChip } from "../frames/FrameHeader.js";
import { useViewApi } from "../stores.js";

export function FidelityDial({ frame }: { frame: Frame }) {
  const facts = useFrameFacts(frame.id);
  const set = useFrameCommands().setFidelity;
  const canvas = useCanvasFidelity();
  if (!set || !facts) return null;
  const level = shownFidelity(facts.fidelity, canvas);
  if (level === "real" && facts.kind === "route") return null;
  return (
    <span
      className="v-dial"
      role="radiogroup"
      aria-label="Fidelity"
      aria-keyshortcuts={FIDELITY_ARIA_SHORTCUT}
      data-testid="editor-frame-dial"
      onPointerDown={(e) => e.stopPropagation()}
    >
      {FIDELITIES.map((l) => (
        <button
          key={l}
          type="button"
          role="radio"
          aria-checked={l === level}
          tabIndex={l === level ? 0 : -1}
          data-testid={`editor-frame-fidelity-${l}`}
          onClick={() => set(frame.id, l)}
          onKeyDown={(e) => {
            const next = fidelityForKey(e.key, level);
            if (!next) return;
            e.preventDefault();
            set(frame.id, next);
            (e.currentTarget.parentElement?.querySelector(`[data-testid="editor-frame-fidelity-${next}"]`) as HTMLElement | null)?.focus();
          }}
        >
          {FIDELITY_LABELS[l]}
        </button>
      ))}
    </span>
  );
}

/** ⇧F: the selected frames take the next level, each from the one it shows; with nothing selected, the whole canvas. */
export function useFidelityKey(): void {
  const view = useViewApi();
  const store = useFramesStore();
  const { setFidelity: set, setCanvasFidelity: setCanvas } = useFrameCommands();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isFidelityShortcut(e)) return;
      const { selection, selected } = view.getState();
      const next = cycleFidelity(selection, selected, (id) => store.getState().frames[id]?.fidelity, canvasFidelity.getState().level);
      if ("canvas" in next) {
        if (!setCanvas) return;
        e.preventDefault();
        canvasFidelity.getState().set(next.canvas);
        setCanvas(next.canvas);
        return;
      }
      if (!set) return;
      e.preventDefault();
      for (const [id, level] of Object.entries(next.frames)) set(id, level);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, store, set, setCanvas]);
}

export const FIDELITY_CHIP: FrameChip = { id: "fidelity", order: 25, kind: "other", Chip: FidelityDial };

registerFrameChip(FIDELITY_CHIP);
