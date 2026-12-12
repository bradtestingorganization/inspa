/**
 * What the draft host holds (DR-7): the scene it draws and the layers to outline. The renderer subscribes to one layer
 * or one child list at a time (`SceneView`), so a patch re-renders only the layers it touched; a layer's object is the
 * same one until an op changes it (`applySceneOp` copies only what it touches).
 */
import { type Scene, type SceneOp, applySceneOp, applySceneOps, emptyScene } from "@inspa/protocol";

export interface HostStore {
  scene(): Scene;
  selection(): readonly string[];
  /** The project's tokens as CSS custom properties, set on the host's root. */
  tokens(): Readonly<Record<string, string>>;
  setTokens(tokens: Readonly<Record<string, string>>): void;
  /** The preview stylesheet of the draft's motion (#1600, `draftMotionPreviewCss`): hover and press play live. */
  motionCss(): string;
  setMotionCss(css: string): void;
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
  let tokens: Readonly<Record<string, string>> = {};
  let motionCss = "";
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  return {
    scene: () => scene,
    selection: () => selection,
    tokens: () => tokens,
    motionCss: () => motionCss,
    setMotionCss(next) {
      if (next === motionCss) return;
      motionCss = next;
      emit();
    },
    setTokens(next) {
      tokens = next;
      emit();
    },
    load(next) {
      scene = next;
      emit();
    },
    patch(ops) {
      let error: string | undefined;
      try {
        scene = applySceneOps(scene, ops); // one copy of the scene for the whole patch
      } catch {
        // A refused op: the ones before it stay applied, the rest are skipped.
        for (const op of ops) {
          try {
            scene = applySceneOp(scene, op);
          } catch (e) {
            error = e instanceof Error ? e.message : String(e);
            break;
          }
        }
      }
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
