/** The canvas goes to a prototype: every step of it in view. */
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
    const ids = steps.map((s) => stepFrameId(slug, s.id));
    const mine = doc.getState().frames.filter((f) => ids.includes(f.id));
    const canvas = document.querySelector<HTMLElement>('[data-testid="editor-canvas"]');
    if (!mine.length || !canvas) return false;
    if (step) view.getState().select(stepFrameId(slug, step));
    glide(view, fitFrames(mine, canvas.clientWidth, canvas.clientHeight, canvasSafeArea(canvas)));
    return true;
  };
}
