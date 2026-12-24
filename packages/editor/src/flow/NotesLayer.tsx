/**
 * Canvas notes (master doc › E05 Flow, FR-16): stickies in the shared doc, never in the code. Each is drawn in the
 * world layer at `notePosition`, so a note anchored to a frame moves with it (a drag included: the frame's place is
 * the doc store's). Text only, 240 px wide by default. A note left empty goes when it loses focus, so N never leaves
 * an accidental blank on the canvas.
 *
 * Right-click a note for its menu: Turn into a prompt puts its text in the composer (nothing is sent) and the note goes.
 * Turn into a comment is left out until a comment can pin to what is under a note: the comments endpoint takes an
 * element's source line, and the canvas can't yet ask a frame which element sits under a point (#742).
 */
import { memo, useCallback, useEffect, useRef } from "react";
import { attachToComposer, composerListening } from "../composer/attach.js";
import type { Frame } from "../doc.js";
import { useCommands, useDoc, useDocApi, useView, useViewApi } from "../stores.js";
import { registerMenu } from "../surfaces/menu.js";
import { openMenu } from "../surfaces/Surfaces.js";
import { notePosition, noteToPrompt, type CanvasNote } from "./flows.js";

/** A note's text as it reads now: its field's, which can be ahead of the doc store while it is being typed in. */
function liveText(id: string, stored: string): string {
  const el = document.querySelector<HTMLTextAreaElement>(`textarea[data-note-id="${CSS.escape(id)}"]`);
  return el ? el.value : stored;
}

export function NotesLayer({ frames }: { frames: readonly Frame[] }) {
  const notes = useDoc((s) => s.notes);
  // While a frame is dragged its notes follow it live (the view store's `dragging`), as the connectors do.
  const dragging = useView((s) => s.dragging);
  const doc = useDocApi();
  const { removeNote } = useCommands();
  // A note's menu (E12 SF-3's one menu); its context is the note's id.
  useEffect(
    () =>
      registerMenu("note", (id) => {
        const note = doc.getState().notes.find((n) => n.id === id);
        // An image note (SF-8) has no text to send; it can only go, with the frame menu's verb for that.
        if (note?.image) return [{ id: "remove", label: "Remove from canvas", run: removeNote ? () => removeNote(note.id) : undefined }];
        return [
          {
            id: "toPrompt",
            label: "Turn into a prompt",
            run:
              note && removeNote && composerListening()
                ? () => {
                    if (attachToComposer(noteToPrompt({ ...note, text: liveText(note.id, note.text) }))) removeNote(note.id);
                  }
                : undefined,
          },
        ];
      }),
    [doc, removeNote],
  );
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
  const view = useViewApi();
  const picked = useView((s) => s.selectedNotes.includes(note.id));
  const at = notePosition(note, frame ? [frame] : []);
  // The field keeps its own text while it is typed in; an Undo changes the note from outside.
  const field = useRef<HTMLTextAreaElement | null>(null);
  const drawn = useCallback((el: HTMLTextAreaElement | null) => {
    field.current = el;
    fitHeight(el);
  }, []);
  useEffect(() => {
    const el = field.current;
    if (!el || el.value === note.text || el === document.activeElement) return;
    el.value = note.text;
    fitHeight(el);
  }, [note.text]);
  if (note.image)
    return (
      <div
        className="ed-note ed-note--image"
        data-note={note.id}
        data-anchor={note.anchor?.frame}
        data-testid="editor-note"
        data-selected={picked ? "" : undefined}
        style={{ left: at.x, top: at.y, width: note.w, height: note.image.h }}
        // A press picks the image (⇧ adds it); Delete then removes it, and the toast's Undo brings it back.
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const cur = view.getState().selectedNotes;
          view.getState().setSelectedNotes(e.shiftKey ? (cur.includes(note.id) ? cur.filter((i) => i !== note.id) : [...cur, note.id]) : [note.id]);
        }}
        onContextMenu={(e) => {
          if (openMenu("note", e.clientX, e.clientY, note.id)) e.preventDefault();
        }}
      >
        <img className="ed-note-img" src={note.image.src} alt={note.text || "Image note"} draggable={false} data-testid="editor-note-image" />
      </div>
    );
  return (
    <div
      className="ed-note"
      data-note={note.id}
      data-anchor={note.anchor?.frame}
      data-testid="editor-note"
      style={{ left: at.x, top: at.y, width: note.w }}
      onContextMenu={(e) => {
        if (openMenu("note", e.clientX, e.clientY, note.id)) e.preventDefault();
      }}
    >
      <textarea
        className="ed-note-text"
        aria-label="Note"
        placeholder="Note"
        defaultValue={note.text}
        readOnly={!commands.editNote}
        rows={3}
        data-note-id={note.id}
        // As tall as its text: it grows while typed into, and it never scrolls.
        ref={drawn}
        onInput={(e) => fitHeight(e.currentTarget)}
        onBlur={(e) => {
          const text = e.currentTarget.value;
          // Gone already (turned into a prompt while it had focus): nothing left to save.
          if (!e.currentTarget.isConnected) return;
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
