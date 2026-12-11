/**
 * The scene doc of each draft frame the editor has open (E16 › DR-1): one Yjs doc and one undo stack per frame, made on
 * first use. Its scene is kept in the draft's canvas document (`inspa/canvas.json` `frames.<id>`, or the explore ref
 * in a repo design: DR-7, #1150) through the host's {@link setDraftSceneStorage}, saved a moment after each change.
 * Without a host that can write it, in this browser's localStorage; a drawing left there before the host could write it
 * is read once, saved to the document, then removed from localStorage.
 */
import * as Y from "yjs";
import { loadScene, saveScene, sceneUndo } from "./yscene.js";

/** Who made the ops on this machine: the undo stack tracks only these, so a teammate's edit is never undone by you. */
export const DRAFT_ORIGIN = "draft-local";

export interface OpenDraft {
  doc: Y.Doc;
  undo: Y.UndoManager;
}

/** Where the host keeps each draft frame's scene (`GET`/`PUT /api/draft-scene?frame=<id>`). */
export interface DraftSceneStorage {
  load: (id: string) => Promise<unknown | null>;
  save: (id: string, scene: unknown) => Promise<void>;
}

const KEY = "inspa:draft-scene:";
const SAVE_AFTER_MS = 300;
const open = new Map<string, OpenDraft>();
let host: DraftSceneStorage | null = null;

/** The host's storage for draft frames' scenes; drafts opened after this use it. */
export function setDraftSceneStorage(storage: DraftSceneStorage | null): void {
  host = storage;
}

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
  const fromLocal = (): unknown | null => {
    try {
      const saved = s?.getItem(KEY + id);
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null; // A scene that no longer parses is left behind: the draft starts empty rather than failing to open.
    }
  };
  const into = (json: unknown) => {
    try {
      // Only into an empty doc: what was drawn before the load finished is kept.
      if (json && !doc.getMap("scene.layers").size) loadScene(doc, json, "load");
    } catch {
      // A scene that no longer parses is not loaded: the draft starts empty rather than failing to open.
    }
  };
  const storage = host;
  let ready = !storage;
  let migrating = false;
  if (!storage) into(fromLocal());
  const undo = sceneUndo(doc, DRAFT_ORIGIN);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const put = () => {
    const json = saveScene(doc);
    if (!storage) {
      try {
        s?.setItem(KEY + id, JSON.stringify(json));
      } catch {
        // storage full or blocked: the draft still works for this session
      }
      return;
    }
    void storage.save(id, json).then(
      () => {
        if (!migrating) return;
        migrating = false;
        try {
          s?.removeItem(KEY + id);
        } catch {
          // storage blocked: the old copy is never read again once the document has the scene
        }
      },
      () => undefined,
    );
  };
  const onUpdate = () => {
    if (!ready) return;
    clearTimeout(timer);
    timer = setTimeout(put, SAVE_AFTER_MS);
  };
  doc.on("update", onUpdate);
  if (storage)
    void storage
      .load(id)
      .then(
        (json) => {
          if (json) return json;
          const old = fromLocal(); // once: an upgrade from the localStorage shortcut
          migrating = !!old;
          return old;
        },
        () => null,
      )
      .then((json) => {
        into(json);
        ready = true;
        if (doc.getMap("scene.layers").size) onUpdate();
      });
  const draft = { doc, undo };
  open.set(id, draft);
  return draft;
}
