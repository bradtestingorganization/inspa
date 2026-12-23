/** The canvas goes to a prototype: every step of it in view, or the one picked with its links. */
import { useContext } from "react";
import { fitFrames } from "../camera.js";
import { canvasSafeArea } from "../canvasCamera.js";
import { glide } from "../inspector/glide.js";
import { EditorContext, useDocApi } from "../stores.js";
import { stepFrameId, type Prototype } from "./prototypes.js";

/** `step`: the one picked. False while the steps are not on the canvas. */
export function useLookAt(): (proto: Prototype, step?: string) => boolean {
  const { view } = useContext(EditorContext)!;
  const doc = useDocApi();
  return ({ slug, doc: { steps } }, step) => {
    const ids = steps.filter((s) => !step || s.id === step).map((s) => stepFrameId(slug, s.id));
    const mine = doc.getState().frames.filter((f) => ids.includes(f.id));
    const canvas = document.querySelector<HTMLElement>('[data-testid="editor-canvas"]');
    if (!mine.length || !canvas) return false;
    if (step) view.getState().select(stepFrameId(slug, step));
    // One step has its links around it: the gap to the next step is in view too.
    const seen = step ? mine.map((f) => ({ ...f, x: f.x - 140, y: f.y - 140, w: f.w + 280, h: f.h + 280 })) : mine;
    glide(view, fitFrames(seen, canvas.clientWidth, canvas.clientHeight, canvasSafeArea(canvas)));
    return true;
  };
}
