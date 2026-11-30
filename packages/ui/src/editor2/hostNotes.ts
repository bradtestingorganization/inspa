/**
 * Canvas notes, host side (#742; master doc › E05 Flow, FR-16): the new editor's notes are the layout's Scratch notes
 * (`scratch`, kind `note`), in the shared doc and never in the code. The layout keeps a note's corner, not its anchor,
 * so the anchor is found again from it on load (`anchoredNote`: the topmost frame its corner is on), and a frame's move
 * takes exactly the notes the doc store anchors to it in the same save (`notesFollow`, called from hostFrames'
 * `withFrame`).
 *
 * Writes go through `api.saveWorkspace` like the frames' (hostFrames.ts): the doc store is mirrored at once, each write
 * reads the layout fresh, and the writes go one after another; a failed one puts the notes back.
 */
import { addNote, anchoredNote, frameUnder, NOTE_H, toast, type CanvasNote, type DocStore, type EditorCommands } from "@inspa/editor";
import type { InspaApi } from "../api.js";
import type { WorkspaceDoc } from "../canvasModel.js";
import { IMAGE_MAX, IMAGE_NAME } from "../scratchModel.js";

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

/** Where a stored image is served (`GET /api/scratch/images/<name>`). */
export const imageSrc = (name: string): string => `/api/scratch/images/${encodeURIComponent(name)}`;

/** A layout item the canvas draws as a note: a sticky, or a picture (E12 SF-8 image note). */
const isNote = (d: { kind: string }): boolean => d.kind === "note" || d.kind === "image";

/** The layout's notes as the editor draws them, each anchored to the frame its corner is on; pictures included. */
export function notesOf(ws: WorkspaceDoc, frames: readonly Box[] = frameBoxes(ws)): CanvasNote[] {
  return (ws.scratch ?? []).filter(isNote).map((d) => {
    const n = anchoredNote({ id: d.id, text: d.text ?? "", x: d.x, y: d.y, w: d.w }, frames);
    return d.kind === "image" && d.image ? { ...n, image: { src: imageSrc(d.image), h: d.h } } : n;
  });
}

/**
 * `after` is `before` with frame `id` moved: the notes anchored to it move by the same amount, so a reload finds them
 * on it again. Nothing else changes.
 *
 * `anchored` names those notes: the ids whose anchor in the editor's doc store is this frame. The editor anchors a note
 * once and keeps it, so this is the truth; working it out again from the layout (the topmost frame under the note's
 * corner) goes wrong once frames overlap, e.g. a frame dropped over another frame's note, or an arrange moving frames
 * onto each other's old places. Left out (no doc store to ask), the anchor is worked out from `before` as on load.
 */
export function notesFollow(before: WorkspaceDoc, after: WorkspaceDoc, id: string, anchored?: readonly string[]): WorkspaceDoc {
  const was = frameBoxes(before);
  const from = was.find((f) => f.id === id);
  const to = frameBoxes(after).find((f) => f.id === id);
  if (!from || !to || (from.x === to.x && from.y === to.y) || !after.scratch?.some(isNote)) return after;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const follows = anchored ? (d: { id: string }) => anchored.includes(d.id) : (d: { x: number; y: number }) => frameUnder({ x: d.x, y: d.y }, was)?.id === id;
  return {
    ...after,
    scratch: after.scratch.map((d) => (isNote(d) && follows(d) ? { ...d, x: d.x + dx, y: d.y + dy } : d)),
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
  return { ...ws, scratch: (ws.scratch ?? []).filter((d) => !(d.id === id && isNote(d))) };
}

/** The layout with a new picture (its stored `image` name), its box where the editor's note is. */
export function withImage(ws: WorkspaceDoc, n: CanvasNote, image: string): WorkspaceDoc {
  const h = n.image?.h ?? NOTE_H;
  return { ...ws, scratch: [...(ws.scratch ?? []).filter((d) => d.id !== n.id), { id: n.id, kind: "image", x: n.x, y: n.y, w: n.w, h, image }] };
}

/** A picture's box: its longest side at most IMAGE_MAX (the layout's rule for reference images), its shape kept. */
export function imageBox(natural: { w: number; h: number }): { w: number; h: number } {
  const scale = Math.min(1, IMAGE_MAX / Math.max(natural.w, natural.h, 1));
  return { w: Math.max(40, Math.round(natural.w * scale)), h: Math.max(40, Math.round(natural.h * scale)) };
}

/** A file's bytes in base64 (the image store's `{data}`), read by the browser rather than byte by byte. */
export function fileBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(r.error ?? new Error("That image couldn't be read"));
    r.readAsDataURL(file);
  });
}

/** A picture's natural size; a picture the browser can't read is reported as a square. */
async function naturalSize(file: Blob): Promise<{ w: number; h: number }> {
  try {
    const bmp = await createImageBitmap(file);
    const size = { w: bmp.width, h: bmp.height };
    bmp.close();
    return size;
  } catch {
    return { w: IMAGE_MAX / 2, h: IMAGE_MAX / 2 };
  }
}

/**
 * SF-8's image note over the layout: the picture is stored (`POST /api/scratch/images`, never in the repo), then a
 * layout image is added with its centre at `at`, anchored as notes are. A picture that can't be stored says why and
 * adds nothing. None without a layout or the image store.
 */
export function imageNoteCommand(
  api: InspaApi,
  doc: DocStore,
  frames: () => readonly Box[],
  size: (file: Blob) => Promise<{ w: number; h: number }> = naturalSize,
): Pick<EditorCommands, "addImageNote"> {
  if (!api.getWorkspace || !api.saveWorkspace || !api.uploadScratchImage) return {};
  let queue: Promise<void> = Promise.resolve();
  return {
    addImageNote: async (file, at) => {
      let name: string;
      let box: { w: number; h: number };
      try {
        let natural: { w: number; h: number };
        [{ name }, natural] = await Promise.all([api.uploadScratchImage!(await fileBase64(file)), size(file)]);
        box = imageBox(natural);
      } catch (e) {
        toast(e instanceof Error && e.message ? e.message.replace(/\.$/, "") : "That image couldn't go on the canvas");
        return;
      }
      if (!IMAGE_NAME.test(name)) return;
      const id = `image-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const note: CanvasNote = {
        ...addNote(id, { x: Math.round(at.x - box.w / 2), y: Math.round(at.y - box.h / 2) }, frames(), "", box.w),
        image: { src: imageSrc(name), h: box.h },
      };
      const back = doc.getState().notes;
      doc.getState().mirror({ notes: [...back.filter((x) => x.id !== id), note] });
      const write = queue.then(async () => {
        try {
          const { workspace } = await api.getWorkspace!();
          await api.saveWorkspace!(withImage(workspace, note, name));
        } catch {
          doc.getState().mirror({ notes: doc.getState().notes.filter((x) => x.id !== id) });
          toast("The image note couldn't be saved");
        }
      });
      queue = write;
      await write;
    },
  };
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
