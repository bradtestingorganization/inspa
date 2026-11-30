/**
 * "Make this" (#449; master doc › PF-Explore, "Sketch to lo-fi draft"): a draft frame with sketch marks on it can be
 * built from them. The sketch becomes a picture attached to the composer's prompt (the composer takes images from a
 * paste, so this hands it one the way a person would), with a one-result prompt written for it; the person sends it.
 * Marks and words go with the run as for any other sketch (OV-12). Joins the header at order 8 on draft frames only.
 */
import type { Frame } from "../doc.js";
import { useFrameFacts } from "../frames/facts.js";
import { registerFrameChip, type FrameChip } from "../frames/FrameHeader.js";
import { useSketchMarks } from "../overlay/sketch-marks.js";
import { renderSketchPng, sketchPrompt } from "./sketchImage.js";

/** Put `text` and the picture in the composer, as typed and pasted. False when there is no composer to take them. */
export function handToComposer(text: string, image: File | null): boolean {
  const input = document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]');
  if (!input) return false;
  input.focus();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  if (image) {
    const dt = new DataTransfer();
    dt.items.add(image);
    input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }
  return true;
}

export function MakeThisChip({ frame }: { frame: Frame }) {
  const facts = useFrameFacts(frame.id);
  const marks = useSketchMarks().filter((m) => m.frameId === frame.id);
  if (!frame.draft || facts?.kind !== "draft" || !marks.length) return null;
  return (
    <button
      type="button"
      className="v-chip v-chip--on"
      data-testid="editor-frame-make-this"
      title="Build a draft from this sketch: the picture goes into the composer"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => void renderSketchPng(marks, frame, `${frame.name}-sketch.png`).then((img) => handToComposer(sketchPrompt(frame.name, marks), img))}
    >
      Make this
    </button>
  );
}

export const MAKE_THIS_CHIP: FrameChip = { id: "make-this", order: 8, kind: "other", Chip: MakeThisChip };

registerFrameChip(MAKE_THIS_CHIP);
