/**
 * The draft scene in the canvas document (DR-1): `@inspa/protocol`'s layers as a Yjs doc, so a change is one op that
 * merges between people and undoes per person (`sceneUndo`). The ops and their rules are the protocol's
 * (`checkSceneOp`); this file only stores them. The Yjs binding lives here, not in the protocol, which stays
 * zod-only so the draft host's iframe and the MCP tools can read a scene without pulling Yjs in.
 *
 * Layout in the doc: `scene.layers`: id → Y.Map of the layer's fields (each value is plain JSON, so two people editing
 * different fields of one layer merge); `scene.children`: parent id ("" is the canvas) → Y.Array of child ids, back to
 * front. The same op through `applySceneOp` (protocol) and `applyOp` here gives the same scene (yscene.test.ts).
 */
import * as Y from "yjs";
import {
  ROOT,
  type Layer,
  type Scene,
  type SceneJson,
  type SceneOp,
  checkSceneOp,
  descendants,
  emptyScene,
  normalizeSceneOp,
  sceneFromJson,
  sceneToJson,
} from "@inspa/protocol";

const layersOf = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>("scene.layers");
const childrenOf = (doc: Y.Doc) => doc.getMap<Y.Array<string>>("scene.children");

/** The scene as it is in the doc now. */
export function readScene(doc: Y.Doc): Scene {
  const scene = emptyScene();
  layersOf(doc).forEach((m, id) => (scene.layers[id] = m.toJSON() as Layer));
  childrenOf(doc).forEach((a, parent) => (scene.children[parent] = a.toArray()));
  return scene;
}

const list = (doc: Y.Doc, parent: string): Y.Array<string> => {
  const m = childrenOf(doc);
  let a = m.get(parent);
  if (!a) m.set(parent, (a = new Y.Array<string>()));
  return a;
};

const detach = (doc: Y.Doc, id: string, parent: string) => {
  const a = list(doc, parent);
  const at = a.toArray().indexOf(id);
  if (at >= 0) a.delete(at, 1);
};

const attach = (doc: Y.Doc, id: string, parent: string, index?: number) => {
  const a = list(doc, parent);
  a.insert(Math.min(index ?? a.length, a.length), [id]);
};

/** The scene read lazily from the doc, one layer or child list at a time, so one op never reads the whole scene. */
const lazyScene = (doc: Y.Doc): Scene => {
  const lazy = <T>(read: (key: string) => T) => new Proxy({} as Record<string, T>, { get: (_, k) => (typeof k === "string" ? read(k) : undefined) });
  return {
    layers: lazy((id) => layersOf(doc).get(id)?.toJSON() as Layer | undefined) as Record<string, Layer>,
    children: lazy((parent) => childrenOf(doc).get(parent)?.toArray()) as Record<string, string[]>,
  };
};

/**
 * Applies one op in one transaction, so one op is one undo step. Throws `SceneError` (from the protocol's check) before
 * anything changes. `origin` names who made it: the undo manager and observers tell people apart by it. It reads only
 * the layers the op names (and, for a delete, that subtree), so it costs the same at 2,000 layers as at 20.
 */
export function applyOp(doc: Y.Doc, rawOp: SceneOp, origin?: unknown): void {
  const scene = lazyScene(doc);
  const op = normalizeSceneOp(scene, rawOp);
  checkSceneOp(scene, op);
  const parentOf = (id: string) => (layersOf(doc).get(id)!.get("parent") as string | null) ?? ROOT;
  doc.transact(() => {
    const layers = layersOf(doc);
    switch (op.op) {
      case "create": {
        layers.set(op.layer.id, new Y.Map(Object.entries(op.layer)));
        attach(doc, op.layer.id, op.layer.parent ?? ROOT, op.index);
        break;
      }
      case "update": {
        const m = layers.get(op.id)!;
        for (const [k, v] of Object.entries(op.patch)) m.set(k, v);
        for (const k of op.unset ?? []) m.delete(k);
        break;
      }
      case "move": {
        detach(doc, op.id, parentOf(op.id));
        layers.get(op.id)!.set("parent", op.parent);
        attach(doc, op.id, op.parent ?? ROOT, op.index);
        break;
      }
      case "reorder": {
        const parent = parentOf(op.id);
        detach(doc, op.id, parent);
        attach(doc, op.id, parent, op.index);
        break;
      }
      case "delete": {
        const gone = [op.id, ...descendants(scene, op.id)];
        detach(doc, op.id, parentOf(op.id));
        for (const id of gone) {
          layers.delete(id);
          childrenOf(doc).delete(id);
        }
      }
    }
  }, origin);
}

/** Loads `canvas.json`'s scene (the `scene` key's value) into an empty doc, as one transaction. */
export function loadScene(doc: Y.Doc, json: unknown, origin?: unknown): void {
  const scene = sceneFromJson(json);
  doc.transact(() => {
    for (const layer of sceneToJson(scene).layers) applyOp(doc, { op: "create", layer }, origin);
  }, origin);
}

/** The doc's scene as `canvas.json` keeps it. */
export const saveScene = (doc: Y.Doc): SceneJson => sceneToJson(readScene(doc));

/** An undo stack for one person's ops (the ones made with `origin`); a teammate's ops are not undone by it. */
export const sceneUndo = (doc: Y.Doc, origin: unknown): Y.UndoManager =>
  new Y.UndoManager([layersOf(doc), childrenOf(doc)], { trackedOrigins: new Set([origin]), captureTimeout: 0 });
