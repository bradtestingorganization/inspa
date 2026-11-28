/**
 * Asset drop (#314): a file dragged from the desktop straight onto the canvas only reaches the
 * app's document, so the overlay tells the UI (`inspa:file-drag`, `inspa:file-drop`), which
 * shows its drop zone above the frame. Only to the hello origin, and not while presenting.
 */
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";
import { PROTOCOL_VERSION } from "../protocol.js";

export function installFileDrop(ctx: OverlayContext): OverlayFeature {
  const { win, post } = ctx;
  // Asset drop (#314): a file drag that enters the window straight over the canvas only
  // reaches this document, so tell the UI (it shows its drop zone above the frame).
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  const onDragEnter = (e: DragEvent) => {
    const parentOrigin = ctx.parentOrigin;
    if (ctx.presenting || !parentOrigin || !hasFiles(e)) return;
    post({ type: "inspa:file-drag", version: PROTOCOL_VERSION }, parentOrigin);
  };
  const onDragOver = (e: DragEvent) => {
    const parentOrigin = ctx.parentOrigin;
    // Let a drop land here (instead of the browser opening the file) unless the app took it.
    if (ctx.presenting || !parentOrigin || e.defaultPrevented || !hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  };
  const onDrop = (e: DragEvent) => {
    const parentOrigin = ctx.parentOrigin;
    if (ctx.presenting || !parentOrigin || e.defaultPrevented || !hasFiles(e)) return;
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (file) post({ type: "inspa:file-drop", version: PROTOCOL_VERSION, file }, parentOrigin);
  };

  // Bubble phase: the app's own drop targets go first.
  win.addEventListener("dragenter", onDragEnter);
  win.addEventListener("dragover", onDragOver);
  win.addEventListener("drop", onDrop);

  return {
    dispose() {
      win.removeEventListener("dragenter", onDragEnter);
      win.removeEventListener("dragover", onDragOver);
      win.removeEventListener("drop", onDrop);
    },
  };
}
