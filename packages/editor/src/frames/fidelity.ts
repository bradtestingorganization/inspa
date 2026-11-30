/**
 * The fidelity dial's per-person state (FR-18; master doc › E15: "Per frame, or the whole canvas … A view only: the code
 * never changes. ⇧F cycles; share links keep the setting."). The per-frame level lives in the frame's facts (the host's
 * `setFidelity`); the whole-canvas level lives here, in a small store of its own, never in the doc or `view.ts`, so a
 * teammate never sees it and nothing is written. A frame shows its own level, else the canvas's, else Real
 * (`fidelityOf` from @inspa/kit/fidelity).
 *
 * ⇧F acts on the selected frames, each from the level it shows; with nothing selected it acts on the canvas.
 */
import { fidelityOf, nextFidelity, type Fidelity } from "@inspa/kit/fidelity";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

export type { Fidelity };

export interface CanvasFidelityState {
  /** The whole canvas's level. Real until the person turns the canvas dial or presses ⇧F with nothing selected. */
  level: Fidelity;
  set: (level: Fidelity) => void;
}

/** One per editor window: the canvas level is the person's own view, like the camera. */
export const canvasFidelity = createStore<CanvasFidelityState>()((set) => ({
  level: "real",
  set: (level) => set({ level: fidelityOf(level) }),
}));

export function useCanvasFidelity(): Fidelity {
  return useStore(canvasFidelity, (s) => s.level);
}

/** The level a frame shows: its own, else the canvas's, else Real. */
export function shownFidelity(own: string | null | undefined, canvas: string | null | undefined): Fidelity {
  return fidelityOf(own, canvas);
}

/** What ⇧F changes: the selected frames (the multi-selection, else the one selected frame), or the canvas. */
export function fidelityTarget(selection: readonly string[], selected: string | null): { frames: string[] } | { canvas: true } {
  const ids = selection.length ? [...selection] : selected ? [selected] : [];
  return ids.length ? { frames: ids } : { canvas: true };
}

/**
 * One ⇧F: each selected frame takes the level after the one it shows (its own, else the canvas's); with nothing
 * selected the canvas takes the next level and frames with their own level keep it.
 */
export function cycleFidelity(
  selection: readonly string[],
  selected: string | null,
  own: (id: string) => string | null | undefined,
  canvas: Fidelity,
): { frames: Record<string, Fidelity> } | { canvas: Fidelity } {
  const target = fidelityTarget(selection, selected);
  if ("canvas" in target) return { canvas: nextFidelity(canvas) };
  return { frames: Object.fromEntries(target.frames.map((id) => [id, nextFidelity(shownFidelity(own(id), canvas))])) };
}
