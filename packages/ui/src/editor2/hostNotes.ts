/**
 * Canvas notes, host side (#742; master doc › E05 Flow, FR-16): the new editor's notes are the layout's Scratch notes
 * (`scratch`, kind `note`), in the shared doc and never in the code. The layout keeps a note's corner, not its anchor,
 * so the anchor is found again from it (`anchoredNote`: the topmost frame its corner is on), and a frame's move takes
 * its notes with it in the same save (`notesFollow`, called from hostFrames' `withFrame`).
 *
 * Writes go through `api.saveWorkspace` like the frames' (hostFrames.ts): the doc store is mirrored at once, each write
 * reads the layout fresh, and the writes go one after another; a failed one puts the notes back.
 */
import { anchoredNote, frameUnder, NOTE_H, type CanvasNote, type DocStore, type EditorCommands } from "@inspa/editor";
import type { InspaApi } from "../api.js";
import type { WorkspaceDoc } from "../canvasModel.js";

type Box = { id: string; x: number; y: number; w: number; h: number };

/** The frames' boxes in the order the canvas draws them (EditorHost's docOf): flow order, the other screens, drafts. */
export function frameBoxes(ws: WorkspaceDoc): Box[] {
  const byId = new Map(ws.screens.map((s) => [s.id, s]));
  const seen = new Set<string>();
  const out: Box[] = [];
  for (const id of [...(ws.flows ?? []).flatMap((f) => f.screens), ...ws.screens.map((s) => s.id)]) {
    const s = byId.get(id);
    if (!s || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, x: s.x, y: s.y, w: s.w, h: s.h });
  }
  for (const d of ws.scratch ?? []) if (d.kind === "draft") out.push({ id: d.id, x: d.x, y: d.y, w: d.w, h: d.h });
  return out;
}

/** The layout's notes as the editor draws them, each anchored to the frame its corner is on. */
export function notesOf(ws: WorkspaceDoc, frames: readonly Box[] = frameBoxes(ws)): CanvasNote[] {
  return (ws.scratch ?? []).filter((d) => d.kind === "note").map((d) => anchoredNote({ id: d.id, text: d.text ?? "", x: d.x, y: d.y, w: d.w }, frames));
}

/**
 * `after` is `before` with frame `id` moved: the notes anchored to it in `before` move by the same amount, so a reload
 * finds them on it again. Nothing else changes.
 */
export function notesFollow(before: WorkspaceDoc, after: WorkspaceDoc, id: string): WorkspaceDoc {
  const was = frameBoxes(before);
  const from = was.find((f) => f.id === id);
  const to = frameBoxes(after).find((f) => f.id === id);
  if (!from || !to || (from.x === to.x && from.y === to.y) || !after.scratch?.some((d) => d.kind === "note")) return after;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  return {
    ...after,
    scratch: after.scratch.map((d) => (d.kind === "note" && frameUnder({ x: d.x, y: d.y }, was)?.id === id ? { ...d, x: d.x + dx, y: d.y + dy } : d)),
  };
}

/** The layout with a new note (its corner where the editor put it, anchored or not). */
export function withNote(ws: WorkspaceDoc, n: CanvasNote): WorkspaceDoc {
  return { ...ws, scratch: [...(ws.scratch ?? []).filter((d) => d.id !== n.id), { id: n.id, kind: "note", x: n.x, y: n.y, w: n.w, h: NOTE_H, text: n.text }] };
}

export function withNoteText(ws: WorkspaceDoc, id: string, text: string): WorkspaceDoc {
  return { ...ws, scratch: (ws.scratch ?? []).map((d) => (d.id === id && d.kind === "note" ? { ...d, text } : d)) };
}

export function withoutNote(ws: WorkspaceDoc, id: string): WorkspaceDoc {
  return { ...ws, scratch: (ws.scratch ?? []).filter((d) => !(d.id === id && d.kind === "note")) };
}

/** The editor's note commands over the layout; none without a layout to save to. */
export function notesCommands(api: InspaApi, doc: DocStore): Pick<EditorCommands, "addNote" | "editNote" | "removeNote"> {
  if (!api.getWorkspace || !api.saveWorkspace) return {};
  let queue: Promise<void> = Promise.resolve();
  const write = (shown: readonly CanvasNote[], change: (ws: WorkspaceDoc) => WorkspaceDoc) => {
    const back = doc.getState().notes;
    doc.getState().mirror({ notes: shown });
    queue = queue.then(async () => {
      try {
        const { workspace } = await api.getWorkspace!();
        await api.saveWorkspace!(change(workspace));
      } catch {
        // The read or the save failed: the notes go back, visibly (docs/polish.md).
        doc.getState().mirror({ notes: back });
      }
    });
  };
  const notes = () => doc.getState().notes;
  return {
    addNote: (n) => write([...notes().filter((x) => x.id !== n.id), n], (ws) => withNote(ws, n)),
    editNote: (id, text) =>
      write(
        notes().map((x) => (x.id === id ? { ...x, text } : x)),
        (ws) => withNoteText(ws, id, text),
      ),
    removeNote: (id) =>
      write(
        notes().filter((x) => x.id !== id),
        (ws) => withoutNote(ws, id),
      ),
  };
}
