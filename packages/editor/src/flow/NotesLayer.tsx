/**
 * Canvas notes (master doc › E05 Flow, FR-16): stickies in the shared doc, never in the code. Each is drawn in the
 * world layer at `notePosition`, so a note anchored to a frame moves with it (a drag included: the frame's place is
 * the doc store's). Text only, 240 px wide by default. A note left empty goes when it loses focus, so N never leaves
 * an accidental blank on the canvas.
 */
import { memo } from "react";
import type { Frame } from "../doc.js";
import { useCommands, useDoc, useView } from "../stores.js";
import { notePosition, type CanvasNote } from "./flows.js";

export function NotesLayer({ frames }: { frames: readonly Frame[] }) {
  const notes = useDoc((s) => s.notes);
  // While a frame is dragged its notes follow it live (the view store's `dragging`), as the connectors do.
  const dragging = useView((s) => s.dragging);
  if (!notes.length) return null;
  const frameOf = (id: string): Frame | undefined => {
    const f = frames.find((fr) => fr.id === id);
    return f && dragging?.id === id ? { ...f, x: dragging.x, y: dragging.y } : f;
  };
  return (
    <div className="ed-notes" data-testid="editor-notes">
      {notes.map((n) => (
        <NoteView key={n.id} note={n} frame={n.anchor ? frameOf(n.anchor.frame) : undefined} />
      ))}
    </div>
  );
}

/** The note that takes the keyboard as soon as it is drawn (a new one from N or Add a note), so no key is lost. */
let focusOnMount: string | null = null;
export function focusNoteWhenDrawn(id: string): void {
  focusOnMount = id;
}

function fitHeight(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  if (el.dataset.noteId && el.dataset.noteId === focusOnMount) {
    focusOnMount = null;
    el.focus();
  }
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
  el.scrollTop = 0;
}

const NoteView = memo(function NoteView({ note, frame }: { note: CanvasNote; frame: Frame | undefined }) {
  const commands = useCommands();
  const at = notePosition(note, frame ? [frame] : []);
  return (
    <div className="ed-note" data-note={note.id} data-anchor={note.anchor?.frame} data-testid="editor-note" style={{ left: at.x, top: at.y, width: note.w }}>
      <textarea
        className="ed-note-text"
        aria-label="Note"
        placeholder="Note"
        defaultValue={note.text}
        readOnly={!commands.editNote}
        rows={3}
        data-note-id={note.id}
        // As tall as its text: it grows while typed into, and it never scrolls.
        ref={fitHeight}
        onInput={(e) => fitHeight(e.currentTarget)}
        onBlur={(e) => {
          const text = e.currentTarget.value;
          if (!text.trim() && commands.removeNote) commands.removeNote(note.id);
          else if (text !== note.text) commands.editNote?.(note.id, text);
        }}
        onKeyDown={(e) => {
          // Esc leaves the note (and keeps what was typed); the canvas keys stay quiet while it has focus.
          if (e.key === "Escape") {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
    </div>
  );
});
