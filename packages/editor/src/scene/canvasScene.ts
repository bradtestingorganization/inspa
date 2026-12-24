/**
 * The canvas's one scene (E16 "Draw anywhere", DR-1): a single Yjs doc and undo stack for everything drawn on the canvas,
 * in canvas coordinates. It is kept in the draft's canvas document (`inspa/canvas.json`, or the explore ref in a repo
 * design: E16 › DR-7, #1150), written through the host; without a host that can write it, in this browser's
 * localStorage. A drawing left in localStorage before the host could write it is read once while the document has none,
 * saved there, and then removed from localStorage, so nobody loses a drawing on upgrade.
 */
import * as Y from "yjs";
import type { Box } from "../doc.js";
import { canvasBox } from "./arrange.js";
import { undoRouter, type UndoRouter } from "../undo/undoRouter.js";
import { loadScene, readScene, saveScene, sceneUndo } from "./yscene.js";

/** Who made the ops on this machine: the undo stack tracks only these. */
export const CANVAS_ORIGIN = "draw-local";

export interface CanvasScene {
  doc: Y.Doc;
  undo: Y.UndoManager;
}

/** Where the scene is kept: the host's workspace, when it has one. */
export interface SceneStorage {
  load?: () => Promise<unknown | null>;
  save?: (scene: unknown) => void | Promise<void>;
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
export const canvasScene = (): CanvasScene => (shared ??= undoableScene(createCanvasScene()));

/** Each stroke, move or rename of a drawing is one change of the window's Undo. */
export function undoableScene(scene: CanvasScene, router: UndoRouter = undoRouter): CanvasScene {
  const { undo } = scene;
  undo.on("stack-item-added", (e: { type: "undo" | "redo" }) => {
    if (e.type === "undo" && !undo.undoing && !undo.redoing) router.add({ undo: () => undo.undo(), redo: () => undo.redo() });
  });
  return scene;
}

/** Where the drawings on the canvas are. */
export function drawnBoxes(): Box[] {
  const scene = readScene(canvasScene().doc);
  return Object.keys(scene.layers).map((id) => canvasBox(scene, id));
}

/**
 * Loads the stored scene into `scene` (once, before the first save, so an empty doc never overwrites it) and saves each
 * change a moment after it. Returns the unbind.
 */
export function bindSceneStorage(scene: CanvasScene, storage: SceneStorage): () => void {
  const { doc } = scene;
  let ready = false;
  let live = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Set while a localStorage drawing is being moved into the host's document: removed once a save lands. */
  let migrating = false;
  const put = (json: unknown) => {
    if (storage.save) {
      const done = storage.save(json);
      if (migrating)
        void Promise.resolve(done).then(
          () => {
            migrating = false;
            try {
              local()?.removeItem(KEY);
            } catch {
              // storage blocked: the copy stays, and is never read again while the document has a scene
            }
          },
          () => undefined,
        );
    } else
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
  const fromLocal = (): unknown | null => {
    try {
      const text = local()?.getItem(KEY);
      return text ? JSON.parse(text) : null;
    } catch {
      return null;
    }
  };
  const read = storage.load
    ? async () => {
        const json = await storage.load!();
        if (json || !storage.save) return json;
        const old = fromLocal(); // once: an upgrade from the localStorage shortcut
        migrating = !!old;
        return old;
      }
    : async () => fromLocal();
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
