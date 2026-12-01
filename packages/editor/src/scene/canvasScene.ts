/**
 * The canvas's one scene (E16 "Draw anywhere", DR-1): a single Yjs doc and undo stack for everything drawn on the canvas,
 * in canvas coordinates. It is kept in the canvas document (the workspace's `scene`, written through the host's
 * workspace save, so a reload keeps it); without a host that can write it, in this browser's localStorage.
 */
import * as Y from "yjs";
import { loadScene, saveScene, sceneUndo } from "./yscene.js";

/** Who made the ops on this machine: the undo stack tracks only these. */
export const CANVAS_ORIGIN = "draw-local";

export interface CanvasScene {
  doc: Y.Doc;
  undo: Y.UndoManager;
}

/** Where the scene is kept: the host's workspace, when it has one. */
export interface SceneStorage {
  load?: () => Promise<unknown | null>;
  save?: (scene: unknown) => void;
}

const KEY = "inspa:canvas-scene";
const SAVE_AFTER_MS = 400;

const local = (): Storage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null; // storage blocked
  }
};

export function createCanvasScene(): CanvasScene {
  const doc = new Y.Doc();
  return { doc, undo: sceneUndo(doc, CANVAS_ORIGIN) };
}

let shared: CanvasScene | null = null;
/** The editor window's scene, made on first use. */
export const canvasScene = (): CanvasScene => (shared ??= createCanvasScene());

/**
 * Loads the stored scene into `scene` (once, before the first save, so an empty doc never overwrites it) and saves each
 * change a moment after it. Returns the unbind.
 */
export function bindSceneStorage(scene: CanvasScene, storage: SceneStorage): () => void {
  const { doc } = scene;
  let ready = false;
  let live = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const put = (json: unknown) => {
    if (storage.save) storage.save(json);
    else
      try {
        local()?.setItem(KEY, JSON.stringify(json));
      } catch {
        // storage full or blocked: the drawing still works for this session
      }
  };
  const onUpdate = () => {
    if (!ready) return;
    clearTimeout(timer);
    timer = setTimeout(() => put(saveScene(doc)), SAVE_AFTER_MS);
  };
  doc.on("update", onUpdate);
  const read = storage.load ?? (async () => (local()?.getItem(KEY) ? JSON.parse(local()!.getItem(KEY)!) : null));
  void read().then(
    (json) => {
      if (!live) return;
      try {
        // Only into an empty doc: what was drawn before the load finished is kept, not replaced.
        if (json && !doc.getMap("scene.layers").size) loadScene(doc, json, "load");
      } catch {
        // A scene that no longer parses is left where it is, not loaded: the canvas starts empty rather than failing.
      }
      ready = true;
      // What was drawn before the load finished was not saved (not ready yet): save it now.
      if (doc.getMap("scene.layers").size) onUpdate();
    },
    () => {
      ready = true;
    },
  );
  return () => {
    live = false;
    clearTimeout(timer);
    doc.off("update", onUpdate);
  };
}
