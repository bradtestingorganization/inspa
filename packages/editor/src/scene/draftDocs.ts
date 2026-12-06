/**
 * The scene doc of each draft frame the editor has open (E16 › DR-1): one Yjs doc and one undo stack per frame, made on
 * first use. Until the canvas document's own write path lands (docs/architecture.md: the canvas doc is mirrored from
 * `canvas.json` and the editor never writes it), a draft's scene is kept in this browser's localStorage.
 *
 * shortcut: localStorage per draft id, not `canvas.json`; swap `load` and `save` for the canvas doc's scene key when
 * the host can write it.
 */
import * as Y from "yjs";
import { loadScene, saveScene, sceneUndo } from "./yscene.js";

/** Who made the ops on this machine: the undo stack tracks only these, so a teammate's edit is never undone by you. */
export const DRAFT_ORIGIN = "draft-local";

export interface OpenDraft {
  doc: Y.Doc;
  undo: Y.UndoManager;
}

const KEY = "inspa:draft-scene:";
const open = new Map<string, OpenDraft>();

const store = (): Storage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null; // storage blocked
  }
};

export function openDraft(id: string): OpenDraft {
  const have = open.get(id);
  if (have) return have;
  const doc = new Y.Doc();
  const s = store();
  try {
    const saved = s?.getItem(KEY + id);
    if (saved) loadScene(doc, JSON.parse(saved));
  } catch {
    // A scene that no longer parses is left behind, not loaded: the draft starts empty rather than failing to open.
  }
  const undo = sceneUndo(doc, DRAFT_ORIGIN);
  let timer: ReturnType<typeof setTimeout> | undefined;
  doc.on("update", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        s?.setItem(KEY + id, JSON.stringify(saveScene(doc)));
      } catch {
        // storage full or blocked: the draft still works for this session
      }
    }, 300);
  });
  const draft = { doc, undo };
  open.set(id, draft);
  return draft;
}
