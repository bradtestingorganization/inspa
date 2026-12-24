/**
 * ⌫ / Delete removes the selected frames from the canvas, as the frame menu's "Remove from canvas" does (the host's
 * `remove`). Never while typing, in Interact, with an element selected (the element's own delete takes the key), or
 * with a sheet open.
 */
import { useContext, useEffect } from "react";
import { isTextField } from "../keys.js";
import { OverlayContext } from "../overlay/selection.js";
import { useCommands, useDocApi, useViewApi } from "../stores.js";
import { toast } from "../surfaces/toasts.js";
import { undoRouter } from "../undo/undoRouter.js";
import { useFrameCommands } from "./facts.js";

export function FrameDeleteKey(): null {
  const view = useViewApi();
  const overlay = useContext(OverlayContext);
  const remove = useFrameCommands().remove;
  const doc = useDocApi();
  const { removeNote, addNote } = useCommands();
  useEffect(() => {
    if (!remove && !removeNote) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "Backspace" && e.key !== "Delete") || e.repeat || e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey)
        return;
      if (isTextField(e.target) || document.activeElement instanceof HTMLIFrameElement) return;
      const o = overlay?.getState();
      if (o && (o.interact || o.selection.length)) return;
      const v = view.getState();
      if (v.sheet || v.historyViewing) return;
      // Images picked on the canvas go the same way a frame does: Delete, then an Undo toast.
      if (v.selectedNotes.length && removeNote) {
        const gone = doc.getState().notes.filter((n) => v.selectedNotes.includes(n.id));
        if (gone.length) {
          e.preventDefault();
          const undo = undoRouter.asOne(() => gone.forEach((n) => removeNote(n.id)));
          v.setSelectedNotes([]);
          toast(gone.length === 1 ? "Removed image from canvas" : `Removed ${gone.length} images from canvas`, {
            ...(addNote ? { undo } : {}),
          });
          return;
        }
      }
      if (!remove) return;
      const ids = v.selection.length ? v.selection : v.selected ? [v.selected] : [];
      if (!ids.length) return;
      e.preventDefault();
      for (const id of ids) remove(id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, overlay, remove, doc, removeNote, addNote]);
  return null;
}
