/**
 * Make this on the selection bar (DR-12, P0-12; master doc › E16 "'Make this' works on any selection of them", PF-Explore
 * "Sketch to lo-fi draft"): a drawn selection with a box in it becomes one lo-fi explore draft, beside the drawing, with
 * no agent run. Hidden when the drawing has no box (an arrow alone: the route would refuse it) or the host can't make one.
 * The label reads "Making…" while the route works; the drawing stays on the canvas as the reference.
 */
import { useEffect, useRef, useState } from "react";
import { registerCommand } from "../composer/commands.js";
import type { Layer, Scene } from "@inspa/protocol";
import type { Frame } from "../doc.js";
import { useFrameCommands } from "../frames/facts.js";
import { drawnOver, hasBox, toSketchDraftMarks } from "./sketchDraft.js";

/** Make the picked drawing (`ids`) into a lo-fi draft; resolves false when nothing was made. */
export function makeThis(
  scene: Scene,
  ids: readonly string[],
  frames: readonly Frame[],
  make: ((marks: ReturnType<typeof toSketchDraftMarks>, over: string | null) => Promise<boolean>) | undefined,
): Promise<boolean> {
  const marks = toSketchDraftMarks(scene, ids);
  if (!make || !hasBox(marks)) return Promise.resolve(false);
  return make(marks, drawnOver(frames, marks)?.id ?? null);
}

export function MakeThisButton({ scene, layers, frames }: { scene: Scene; layers: readonly Layer[]; frames: readonly Frame[] }) {
  const { makeSketch } = useFrameCommands();
  const [busy, setBusy] = useState(false);
  const ids = layers.map((l) => l.id);
  if (!makeSketch || !hasBox(toSketchDraftMarks(scene, ids))) return null;
  return (
    <span className="ed-sbar-slot" data-control="makeThis">
      <button
        type="button"
        className="ed-sbar-btn"
        data-ctl
        data-testid="editor-selbar-make-this"
        aria-busy={busy || undefined}
        disabled={busy}
        title="Make a lo-fi draft from this drawing, with your components"
        onClick={() => {
          setBusy(true);
          void makeThis(scene, ids, frames, makeSketch).finally(() => setBusy(false));
        }}
      >
        {busy ? "Making…" : "Make this"}
      </button>
    </span>
  );
}

/**
 * `/make-this` in the composer (⌘K), registered while the drawn selection has a box and the host can make one (never a
 * row that does nothing). It makes the same draft the bar's button does.
 */
export function useMakeThisCommand(scene: Scene, ids: readonly string[], frames: readonly Frame[]): void {
  const { makeSketch } = useFrameCommands();
  const ok = !!makeSketch && ids.length > 0 && hasBox(toSketchDraftMarks(scene, ids));
  const latest = useRef({ scene, ids, frames, makeSketch });
  latest.current = { scene, ids, frames, makeSketch };
  useEffect(() => {
    if (!ok) return;
    return registerCommand({
      name: "make-this",
      description: "a lo-fi draft from the selected drawing",
      run: () => {
        const l = latest.current;
        void makeThis(l.scene, l.ids, l.frames, l.makeSketch);
      },
    });
  }, [ok]);
}
