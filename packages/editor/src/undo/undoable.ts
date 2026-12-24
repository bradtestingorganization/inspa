/** The commands that change the canvas, each adding how to take it back to the window's one Undo. */
import type { DocStore } from "../doc.js";
import type { CanvasNote } from "../flow/flows.js";
import type { FrameCommands } from "../frames/commands.js";
import type { EditorCommands } from "../stores.js";
import { undoRouter, type UndoRouter } from "./undoRouter.js";

export function undoableFrames(c: FrameCommands, doc: DocStore, router: UndoRouter = undoRouter): FrameCommands {
  const at = (id: string) => doc.getState().frames.find((f) => f.id === id);
  const out: FrameCommands = { ...c };
  const { move, resize, rename } = c;
  /** Makes the change, with what the frame was before it as the way back. */
  const change = (id: string, make: () => void, back: (was: NonNullable<ReturnType<typeof at>>) => () => void) => {
    const was = at(id);
    make();
    if (was) router.add({ can: () => !!at(id), undo: back(was), redo: make });
  };
  if (move)
    out.move = (id, x, y) =>
      change(
        id,
        () => move(id, x, y),
        (was) => () => move(id, was.x, was.y),
      );
  if (resize)
    out.resize = (id, w, h) =>
      change(
        id,
        () => resize(id, w, h),
        (was) => () => resize(id, was.w, was.h),
      );
  if (rename)
    out.rename = (id, name) =>
      change(
        id,
        () => rename(id, name),
        (was) => () => rename(id, was.name),
      );
  return out;
}

export function undoableNotes(c: EditorCommands, doc: DocStore, router: UndoRouter = undoRouter): EditorCommands {
  const { addNote, editNote, removeNote, addImageNote } = c;
  const at = (id: string) => doc.getState().notes.find((n) => n.id === id);
  const out: EditorCommands = { ...c };
  const added = (note: CanvasNote) => {
    if (!addNote || !removeNote) return;
    let last = note;
    router.add({
      can: () => !!at(note.id),
      undo: () => {
        last = at(note.id) ?? last; // with what was written in it since
        removeNote(note.id);
      },
      redo: () => addNote(last),
    });
  };
  if (addNote)
    out.addNote = (note) => {
      addNote(note);
      added(note);
    };
  if (editNote)
    out.editNote = (id, text) => {
      const was = at(id);
      editNote(id, text);
      // The first words of a new note are part of adding it.
      if (was?.text) router.add({ can: () => !!at(id), undo: () => editNote(id, was.text), redo: () => editNote(id, text) });
    };
  if (removeNote)
    out.removeNote = (id) => {
      const was = at(id);
      removeNote(id);
      // One left empty goes by itself.
      if (was && (was.text || was.image) && addNote) router.add({ undo: () => addNote(was), redo: () => removeNote(id) });
    };
  if (addImageNote)
    out.addImageNote = async (file, place) => {
      const before = new Set(doc.getState().notes.map((n) => n.id));
      await addImageNote(file, place);
      const note = doc.getState().notes.find((n) => n.image && !before.has(n.id));
      if (note) added(note);
    };
  return out;
}
