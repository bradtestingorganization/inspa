/**
 * What the draft host holds (DR-7): the scene it draws and the layers to outline. The renderer subscribes to one layer
 * or one child list at a time (`SceneView`), so a patch re-renders only the layers it touched; a layer's object is the
 * same one until an op changes it (`applySceneOp` copies only what it touches).
 */
import { type Scene, type SceneOp, applySceneOp, emptyScene } from "@inspa/protocol";

export interface HostStore {
  scene(): Scene;
  selection(): readonly string[];
  /** Replace the scene (the editor's `init`, also after an undo or a teammate's edit). */
  load(scene: Scene): void;
  /** Apply ops in order; stops at the first invalid one and returns its message (the ones before it stay applied). */
  patch(ops: readonly SceneOp[]): string | undefined;
  select(ids: readonly string[]): void;
  subscribe(listener: () => void): () => void;
}

export function createHostStore(): HostStore {
  let scene = emptyScene();
  let selection: readonly string[] = [];
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  return {
    scene: () => scene,
    selection: () => selection,
    load(next) {
      scene = next;
      emit();
    },
    patch(ops) {
      let error: string | undefined;
      let next = scene;
      for (const op of ops) {
        try {
          next = applySceneOp(next, op);
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
          break;
        }
      }
      scene = next;
      emit();
      return error;
    },
    select(ids) {
      selection = ids;
      emit();
    },
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}
