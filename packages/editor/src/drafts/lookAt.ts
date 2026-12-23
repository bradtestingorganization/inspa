/** The canvas goes to frames, clear of the panels; and to a prototype: every step of it, or the one picked with its links. */
import { useContext, useEffect } from "react";
import { fitFrames } from "../camera.js";
import { canvasSafeArea } from "../canvasCamera.js";
import type { Frame } from "../doc.js";
import { glide } from "../inspector/glide.js";
import { EditorContext, useDocApi } from "../stores.js";
import { stepFrameId, type Prototype } from "./prototypes.js";

/** False while there is nothing to show. */
export function useShow(): (frames: readonly Frame[]) => boolean {
  const { view } = useContext(EditorContext)!;
  return (frames) => {
    const canvas = document.querySelector<HTMLElement>('[data-testid="editor-canvas"]');
    if (!frames.length || !canvas) return false;
    // Any other camera change ends a move: this ends the panel's own shift, which would end ours.
    view.getState().setCamera({ ...view.getState().camera }, "panel");
    glide(view, fitFrames(frames, canvas.clientWidth, canvas.clientHeight, canvasSafeArea(canvas)), undefined, "focus");
    return true;
  };
}

/** Asks the canvas to go to frames that just came onto it: `detail.ids`. */
export const SHOW_FRAMES_EVENT = "inspa:show-frames";

/** Not while one page is open alone, or a sheet is over the canvas. */
export function useShowArrivals(): void {
  const { view } = useContext(EditorContext)!;
  const doc = useDocApi();
  const show = useShow();
  useEffect(() => {
    const on = (e: Event) => {
      const { ids } = (e as CustomEvent<{ ids: readonly string[] }>).detail;
      const { focusedFrame, sheet } = view.getState();
      if (!focusedFrame && !sheet) show(doc.getState().frames.filter((f) => ids.includes(f.id)));
    };
    window.addEventListener(SHOW_FRAMES_EVENT, on);
    return () => window.removeEventListener(SHOW_FRAMES_EVENT, on);
  });
}

/** `step`: the one picked. */
export function useLookAt(): (proto: Prototype, step?: string) => boolean {
  const { view } = useContext(EditorContext)!;
  const doc = useDocApi();
  const show = useShow();
  return ({ slug, doc: { steps } }, step) => {
    const ids = steps.filter((s) => !step || s.id === step).map((s) => stepFrameId(slug, s.id));
    const mine = doc.getState().frames.filter((f) => ids.includes(f.id));
    if (step && mine[0]) view.getState().select(mine[0].id);
    // One step has its links around it: the gap to the next step is in view too.
    return show(step ? mine.map((f) => ({ ...f, x: f.x - 140, y: f.y - 140, w: f.w + 280, h: f.h + 280 })) : mine);
  };
}
