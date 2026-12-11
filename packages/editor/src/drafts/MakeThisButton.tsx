/**
 * Make this on the selection bar (DR-12, P0-12; master doc › E16 "'Make this' works on any selection of them", PF-Explore
 * "Sketch to lo-fi draft"): a drawn selection with a box in it becomes one lo-fi explore draft, beside the drawing, with
 * no agent run. ×3 beside it (#1314; PF-Explore 02 Sketch "one lo-fi draft; ×3 when you ask", E14 SY-1 "Send · ×3") asks
 * for three takes, kept as one explore set A, B, C, each with Pick. Hidden when the drawing has no box (an arrow alone:
 * the route would refuse it) or the host can't make one. The label reads "Making…" while the route works; the drawing
 * stays on the canvas as the reference.
 */
import { useContext, useEffect, useRef, useState } from "react";
import { registerCommand } from "../composer/commands.js";
import type { Layer, Scene } from "@inspa/protocol";
import type { Frame } from "../doc.js";
import type { SketchPage } from "../frames/commands.js";
import { useFrameCommands } from "../frames/facts.js";
import { OverlayContext, type OverlayStore } from "../overlay/selection.js";
import { drawnOver, hasBox, toSketchDraftMarks } from "./sketchDraft.js";

type Make = (
  marks: ReturnType<typeof toSketchDraftMarks>,
  over: string | null,
  takes?: 1 | 3,
  page?: SketchPage,
) => Promise<boolean>;

/**
 * Make the picked drawing (`ids`) into a lo-fi draft (or a set of three with `takes` 3); resolves false when nothing was
 * made. ×3 over a frame also hands the host the live frames' page srcs (`srcs`, the overlay's `inspa:page-srcs`), so it
 * can seed the takes from the screen's own page when route discovery names none (#1366).
 */
export function makeThis(
  scene: Scene,
  ids: readonly string[],
  frames: readonly Frame[],
  make: Make | undefined,
  takes: 1 | 3 = 1,
  srcs?: SketchPage["srcs"],
): Promise<boolean> {
  const marks = toSketchDraftMarks(scene, ids);
  if (!make || !hasBox(marks)) return Promise.resolve(false);
  const over = drawnOver(frames, marks)?.id ?? null;
  // One take keeps the call as it was (#1149); ×3 says so.
  if (takes !== 3) return make(marks, over);
  return over && srcs ? make(marks, over, 3, { srcs }) : make(marks, over, 3);
}

/** The overlay's page srcs now (none outside an overlay, as in a bare test render). */
const srcsOf = (overlay: OverlayStore | null) => overlay?.getState().srcs;

export function MakeThisButton({
  scene,
  layers,
  frames,
}: {
  scene: Scene;
  layers: readonly Layer[];
  frames: readonly Frame[];
}) {
  const { makeSketch } = useFrameCommands();
  const overlay = useContext(OverlayContext);
  const [busy, setBusy] = useState<0 | 1 | 3>(0);
  const ids = layers.map((l) => l.id);
  if (!makeSketch || !hasBox(toSketchDraftMarks(scene, ids))) return null;
  const go = (takes: 1 | 3) => {
    setBusy(takes);
    void makeThis(
      scene,
      ids,
      frames,
      makeSketch,
      takes,
      srcsOf(overlay),
    ).finally(() => setBusy(0));
  };
  return (
    <span className="ed-sbar-slot" data-control="makeThis">
      <button
        type="button"
        className="ed-sbar-btn"
        data-ctl
        data-testid="editor-selbar-make-this"
        aria-busy={busy === 1 || undefined}
        disabled={busy !== 0}
        title="Make a lo-fi draft from this drawing, with your components"
        onClick={() => go(1)}
      >
        {busy === 1 ? "Making…" : "Make this"}
      </button>
      <button
        type="button"
        className="ed-sbar-btn"
        data-ctl
        data-testid="editor-selbar-make-this-x3"
        aria-busy={busy === 3 || undefined}
        aria-label="Make three lo-fi drafts from this drawing"
        disabled={busy !== 0}
        title="Make three lo-fi drafts from this drawing, side by side, to pick from"
        onClick={() => go(3)}
      >
        {busy === 3 ? "Making 3…" : "×3"}
      </button>
    </span>
  );
}

/**
 * `/make-this` and `/make-this-x3` in the composer (⌘K), registered while the drawn selection has a box and the host can
 * make one (never a row that does nothing). They make what the bar's buttons do.
 */
export function useMakeThisCommand(
  scene: Scene,
  ids: readonly string[],
  frames: readonly Frame[],
): void {
  const { makeSketch } = useFrameCommands();
  const overlay = useContext(OverlayContext);
  const ok =
    !!makeSketch && ids.length > 0 && hasBox(toSketchDraftMarks(scene, ids));
  const latest = useRef({ scene, ids, frames, makeSketch, overlay });
  latest.current = { scene, ids, frames, makeSketch, overlay };
  useEffect(() => {
    if (!ok) return;
    const run = (takes: 1 | 3) => () => {
      const l = latest.current;
      void makeThis(
        l.scene,
        l.ids,
        l.frames,
        l.makeSketch,
        takes,
        srcsOf(l.overlay),
      );
    };
    const one = registerCommand({
      name: "make-this",
      description: "a lo-fi draft from the selected drawing",
      run: run(1),
    });
    const three = registerCommand({
      name: "make-this-x3",
      description: "three lo-fi drafts from the selected drawing, to pick from",
      run: run(3),
    });
    return () => {
      one();
      three();
    };
  }, [ok]);
}
