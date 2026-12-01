/**
 * "Make this" (#449, #775, P0-12; master doc › PF-Explore, "Sketch to lo-fi draft"): a frame with a sketch on it can be
 * built from it. When the host makes sketch drafts (`makeSketch`), a draft frame or a screen with a ring on it gets one
 * lo-fi explore draft from the project's own components, beside it, with no agent run (Decisions › Defaults: one
 * result); the marks leave the canvas once it is made. Otherwise, on a draft frame, the sketch becomes a picture
 * attached to the composer's prompt (the composer takes images from a paste, so this hands it one the way a person
 * would), with a one-result prompt written for it; the person sends it. Joins the header at order 8.
 */
import { useContext, useState } from "react";
import type { Frame } from "../doc.js";
import { useFrameCommands, useFrameFacts } from "../frames/facts.js";
import { registerFrameChip, type FrameChip } from "../frames/FrameHeader.js";
import { takeSketchMarks, useSketchMarks, type SketchMark } from "../overlay/sketch-marks.js";
import { OverlayContext } from "../overlay/selection.js";
import { renderSketchPng, sketchPrompt } from "./sketchImage.js";
import { hasBox, toSketchDraftMarks } from "./sketchDraft.js";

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
  const { makeSketch } = useFrameCommands();
  const overlay = useContext(OverlayContext);
  const [busy, setBusy] = useState(false);
  const marks = useSketchMarks().filter((m) => m.frameId === frame.id);
  if (!marks.length) return null;
  const isDraft = !!frame.draft && facts?.kind === "draft";
  // A lo-fi draft needs a ring (a box) to lay out; a screen takes one too (#775). Else the composer path, drafts only.
  const lofi = !!makeSketch && (isDraft || facts?.kind === "route") && hasBox(marks);
  if (!lofi && !isDraft) return null;
  const toComposer = (ms: readonly SketchMark[]) =>
    void renderSketchPng([...ms], frame, `${frame.name}-sketch.png`).then((img) => handToComposer(sketchPrompt(frame.name, ms), img));
  const run = () => {
    if (!lofi || !makeSketch) return toComposer(marks);
    setBusy(true);
    void makeSketch(frame.id, toSketchDraftMarks(marks))
      .then((made) => {
        if (made && overlay) takeSketchMarks(overlay, [frame.id]);
      })
      .finally(() => setBusy(false));
  };
  return (
    <button
      type="button"
      className="v-chip v-chip--on"
      data-testid="editor-frame-make-this"
      aria-busy={busy || undefined}
      disabled={busy}
      title={lofi ? "Make a lo-fi draft from this sketch, with your components" : "Build a draft from this sketch: the picture goes into the composer"}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={run}
    >
      {/* The label stays while it works (disabled, aria-busy): a longer one would shift the header's other chips. */}
      Make this
    </button>
  );
}

export const MAKE_THIS_CHIP: FrameChip = { id: "make-this", order: 8, kind: "other", Chip: MakeThisChip };

registerFrameChip(MAKE_THIS_CHIP);
