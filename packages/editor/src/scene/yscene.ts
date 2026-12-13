/**
 * The draft scene in the canvas document (DR-1): `@inspa/protocol`'s layers as a Yjs doc, so a change is one op that
 * merges between people and undoes per person (`sceneUndo`). The ops and their rules are the protocol's
 * (`checkSceneOp`); this file only stores them. The Yjs binding lives here, not in the protocol, which stays
 * zod-only so the draft host's iframe and the MCP tools can read a scene without pulling Yjs in.
 *
 * Layout in the doc: `scene.layers`: id → Y.Map of the layer's fields (each value is plain JSON, so two people editing
 * different fields of one layer merge). A layer's parent and its place among its siblings are ONE field, `@place`:
 * `{ parent, order }`, `order` a fractional-index key (`order.ts`). Children are derived on read: a parent's layers
 * sorted by `(order, id)`, back to front. So a move or reorder is one last-writer-wins write, and two people moving one
 * layer at once leave it under exactly one parent, listed once (WF-1, DR-1b). A layer whose parent was deleted by
 * someone else meanwhile sits on the canvas rather than vanishing. The same op through `applySceneOp` (protocol) and
 * `applyOp` here gives the same scene (yscene.test.ts). `order` never leaves this file: `Layer`s and `canvas.json`
 * keep order as list order, unchanged.
 *
 * A component instance (DR-6, WF-6, `instance.ts`) keeps its name and source as ONE field, `@component`: `{ name, from }`,
 * so a swap is one write and never mixes two people's halves; each prop is its own field, `@prop:<key>`, so two people
 * setting different props at once both land. `Layer`s and `canvas.json` keep the protocol's flat `component`, `from`
 * and `props`. A component layer written before WF-6 (flat fields in the doc) reads the same, and moves onto the new
 * fields the first time it is updated (`migrateInstance`).
 *
 * Docs written before WF-1 kept `parent` on the layer and a `scene.children` map of id arrays; `migrateScene` turns
 * them into `@place` (the layer's own `parent` wins over the arrays, duplicates are dropped), and `readScene` reads
 * them the same way before they are migrated.
 */
import * as Y from "yjs";
import {
  ROOT,
  type Layer,
  type Scene,
  type SceneJson,
  type SceneOp,
  SceneError,
  checkSceneOp,
  descendants,
  emptyScene,
  normalizeSceneOp,
  sceneFromJson,
  sceneToJson,
} from "@inspa/protocol";
import { keyBetween, keysBetween } from "./order.js";

/** A layer's parent (null: the canvas) and its order key among that parent's children: one field, written at once. */
interface Place {
  parent: string | null;
  order: string;
}
const PLACE = "@place";
const COMPONENT = "@component";
const PROP = "@prop:";
const INSTANCE_FIELDS = ["component", "from", "props"] as const;
const MIGRATE_ORIGIN = "scene-migrate";

const layersOf = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>("scene.layers");
/** Before WF-1 only: parent id → Y.Array of child ids. Emptied by `migrateScene`. */
const legacyChildrenOf = (doc: Y.Doc) => doc.getMap<Y.Array<string>>("scene.children");

const key = (parent: string | null) => parent ?? ROOT;

/** Places for a pre-WF-1 doc's layers that have none yet: the layer's `parent` field wins, the arrays give the order. */
function legacyPlaces(doc: Y.Doc): Map<string, Place> {
  const layers = layersOf(doc);
  const parentOf = new Map<string, string | null>();
  layers.forEach((m, id) => {
    if (!m.has(PLACE)) parentOf.set(id, (m.get("parent") as string | null | undefined) ?? null);
  });
  const lists = new Map<string, string[]>();
  const listed = new Set<string>();
  const add = (id: string) => {
    const k = key(parentOf.get(id)!);
    lists.set(k, [...(lists.get(k) ?? []), id]);
    listed.add(id);
  };
  const arrays = [...legacyChildrenOf(doc).entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [parent, ids] of arrays) for (const id of ids.toArray()) if (!listed.has(id) && parentOf.has(id) && key(parentOf.get(id)!) === parent) add(id);
  // A layer the arrays lost (the bug this layout fixes) goes after its parent's listed children, not nowhere.
  for (const id of [...parentOf.keys()].sort()) if (!listed.has(id)) add(id);
  const out = new Map<string, Place>();
  for (const ids of lists.values()) {
    const orders = keysBetween(null, null, ids.length);
    ids.forEach((id, i) => out.set(id, { parent: parentOf.get(id)!, order: orders[i]! }));
  }
  return out;
}

/**
 * Moves a doc written before WF-1 onto `@place`, in one transaction that no person's undo takes back. Every peer
 * migrating the same doc writes the same places, so they converge. Does nothing for a doc that needs none.
 */
export function migrateScene(doc: Y.Doc): void {
  const legacy = legacyChildrenOf(doc);
  if (!legacy.size) return;
  const places = legacyPlaces(doc);
  doc.transact(() => {
    const layers = layersOf(doc);
    for (const [id, place] of places) {
      const m = layers.get(id)!;
      m.set(PLACE, place);
      m.delete("parent");
    }
    for (const k of [...legacy.keys()]) legacy.delete(k);
  }, MIGRATE_ORIGIN);
}

const rawPlace = (m: Y.Map<unknown>, id: string, legacy?: Map<string, Place>): Place =>
  (m.get(PLACE) as Place | undefined) ?? legacy?.get(id) ?? { parent: null, order: "a0" };

/**
 * True when `id` (a frame) is in a parent cycle and has the smallest id in it. Two people can each move one frame into
 * the other at once; each move was valid where it was made. The cycle's smallest id then reads as top level, so every
 * peer breaks it the same way and nothing in it drops out of the scene.
 */
function breaksCycle(layers: Y.Map<Y.Map<unknown>>, id: string, parent: string, legacy?: Map<string, Place>): boolean {
  let smallest = id;
  let at: string | null = parent;
  for (let steps = 0; at !== null && steps <= layers.size; steps++) {
    if (at === id) return smallest === id;
    if (at < smallest) smallest = at;
    const m = layers.get(at);
    if (!m) return false;
    at = rawPlace(m, at, legacy).parent;
  }
  return false;
}

/** A layer's place as the scene sees it: a parent that no longer exists, or a cycle broken here, means the canvas. */
const placeOf = (layers: Y.Map<Y.Map<unknown>>, id: string, m: Y.Map<unknown>, legacy?: Map<string, Place>): Place => {
  const place = rawPlace(m, id, legacy);
  if (place.parent === null) return place;
  if (!layers.has(place.parent)) return { parent: null, order: place.order };
  // Only a frame can be a parent, so only a frame can be in a cycle.
  if (m.get("kind") === "frame" && breaksCycle(layers, id, place.parent, legacy)) return { parent: null, order: place.order };
  return place;
};

const toLayer = (m: Y.Map<unknown>, place: Place): Layer => {
  const { [PLACE]: _place, ...fields } = m.toJSON() as Record<string, unknown>;
  if (fields[COMPONENT]) {
    const { name, from } = fields[COMPONENT] as { name: string; from?: string };
    delete fields[COMPONENT];
    const props: Record<string, unknown> = {};
    for (const k of Object.keys(fields))
      if (k.startsWith(PROP)) {
        props[k.slice(PROP.length)] = fields[k];
        delete fields[k];
      }
    Object.assign(fields, { component: name, ...(from ? { from } : {}), ...(Object.keys(props).length ? { props } : {}) });
  }
  return { ...fields, parent: place.parent } as Layer;
};

/** A component layer's own fields as the doc keeps them: `@component` and one `@prop:<key>` per prop. */
function instanceFields(fields: Record<string, unknown>): [string, unknown][] {
  const { component, from, props, ...rest } = fields;
  return [
    ...Object.entries(rest),
    [COMPONENT, { name: component, ...(from ? { from } : {}) }],
    ...Object.entries((props as Record<string, unknown> | undefined) ?? {}).map(([k, v]): [string, unknown] => [PROP + k, v]),
  ];
}
const docFields = (fields: Record<string, unknown>): [string, unknown][] =>
  fields.kind === "component" ? instanceFields(fields) : Object.entries(fields);

/** Moves a component layer written before WF-6 (flat `component`, `from`, `props`) onto `@component` and `@prop:` fields. */
function migrateInstance(m: Y.Map<unknown>): void {
  if (m.get("kind") !== "component" || m.has(COMPONENT)) return;
  const flat = Object.fromEntries(INSTANCE_FIELDS.filter((k) => m.has(k)).map((k) => [k, m.get(k)]));
  for (const k of INSTANCE_FIELDS) m.delete(k);
  for (const [k, v] of instanceFields({ kind: "component", ...flat })) if (k !== "kind") m.set(k, v);
}

/** An update's patch and unset on a component layer: the name and source rewritten as one field, props key by key. */
function updateInstance(m: Y.Map<unknown>, patch: Record<string, unknown>, unset: readonly string[]): void {
  const cur = m.get(COMPONENT) as { name: string; from?: string };
  if ("component" in patch || "from" in patch || unset.includes("from")) {
    const name = (patch.component as string | undefined) ?? cur.name;
    const from = unset.includes("from") ? undefined : "from" in patch ? (patch.from as string | undefined) : cur.from;
    m.set(COMPONENT, { name, ...(from ? { from } : {}) });
  }
  if ("props" in patch || unset.includes("props")) {
    const next = unset.includes("props") ? {} : ((patch.props as Record<string, unknown> | undefined) ?? {});
    for (const k of [...m.keys()]) if (k.startsWith(PROP) && !(k.slice(PROP.length) in next)) m.delete(k);
    for (const [k, v] of Object.entries(next)) if (JSON.stringify(m.get(PROP + k)) !== JSON.stringify(v)) m.set(PROP + k, v);
  }
  for (const [k, v] of Object.entries(patch)) if (!(INSTANCE_FIELDS as readonly string[]).includes(k)) m.set(k, v);
  for (const k of unset) if (!(INSTANCE_FIELDS as readonly string[]).includes(k)) m.delete(k);
}

const byOrder = (a: { order: string; id: string }, b: { order: string; id: string }) =>
  a.order < b.order ? -1 : a.order > b.order ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** The scene as it is in the doc now. */
export function readScene(doc: Y.Doc): Scene {
  const scene = emptyScene();
  const layers = layersOf(doc);
  const legacy = legacyChildrenOf(doc).size ? legacyPlaces(doc) : undefined;
  const groups = new Map<string, { id: string; order: string }[]>();
  layers.forEach((m, id) => {
    const place = placeOf(layers, id, m, legacy);
    scene.layers[id] = toLayer(m, place);
    const k = key(place.parent);
    let g = groups.get(k);
    if (!g) groups.set(k, (g = []));
    g.push({ id, order: place.order });
  });
  for (const [parent, g] of groups) scene.children[parent] = g.sort(byOrder).map((s) => s.id);
  return scene;
}

/** One parent's children with their maps, back to front, leaving out `except`. */
const siblings = (doc: Y.Doc, parent: string | null, except?: string) => {
  const layers = layersOf(doc);
  const out: { id: string; order: string; m: Y.Map<unknown> }[] = [];
  layers.forEach((m, id) => {
    if (id === except) return;
    const place = placeOf(layers, id, m);
    if (place.parent === parent) out.push({ id, order: place.order, m });
  });
  return out;
};

/**
 * The order key for a layer going to `index` among `parent`'s children (after `except`, the layer itself, is taken out).
 * An append reads only the last key. Two people who put a layer at the same place at once get the same key (the id
 * breaks the tie); a later insert between such a pair first gives the tied run fresh keys, in the same transaction.
 */
function orderAt(doc: Y.Doc, parent: string | null, index: number | undefined, except?: string): string {
  const sibs = siblings(doc, parent, except);
  if (index === undefined || index >= sibs.length) {
    let last: string | null = null;
    for (const s of sibs) if (last === null || s.order > last) last = s.order;
    return keyBetween(last, null);
  }
  sibs.sort(byOrder);
  const lo = index > 0 ? sibs[index - 1]!.order : null;
  let hi = sibs[index]!.order;
  if (lo !== null && hi <= lo) {
    let end = index;
    while (end < sibs.length && sibs[end]!.order <= lo) end++;
    const fresh = keysBetween(lo, sibs[end]?.order ?? null, end - index);
    for (let i = index; i < end; i++) sibs[i]!.m.set(PLACE, { parent, order: fresh[i - index]! } satisfies Place);
    hi = fresh[0]!;
  }
  return keyBetween(lo, hi);
}

/** The scene read lazily from the doc, one layer at a time, so a check never reads the whole scene. */
const lazyScene = (doc: Y.Doc): Pick<Scene, "layers"> => {
  const layers = layersOf(doc);
  const read = (id: string) => {
    const m = layers.get(id);
    return m ? toLayer(m, placeOf(layers, id, m)) : undefined;
  };
  return { layers: new Proxy({} as Record<string, Layer>, { get: (_, k) => (typeof k === "string" ? read(k) : undefined) }) };
};

/** Every parent's children, for a delete's subtree: one pass over the layers. */
const childIndex = (doc: Y.Doc): Scene => ({ layers: {}, children: readChildren(doc) });
const readChildren = (doc: Y.Doc): Record<string, string[]> => {
  const layers = layersOf(doc);
  const out: Record<string, string[]> = {};
  layers.forEach((m, id) => (out[key(placeOf(layers, id, m).parent)] ??= []).push(id));
  return out;
};

/**
 * Applies one op in one transaction, so one op is one undo step. Throws `SceneError` (from the protocol's check) before
 * anything changes. `origin` names who made it: the undo manager and observers tell people apart by it. A create,
 * update, move or reorder writes only the layer it names (it reads its new siblings' order keys; only an insert between
 * two layers that landed on the same key also rewrites theirs).
 */
export function applyOp(doc: Y.Doc, rawOp: SceneOp, origin?: unknown): void {
  migrateScene(doc);
  const scene = lazyScene(doc);
  const op = normalizeSceneOp(scene, rawOp);
  checkSceneOp(scene, op);
  if (op.op === "update" && (PLACE in op.patch || op.unset?.includes(PLACE))) throw new SceneError(`${PLACE} can't be updated`);
  doc.transact(() => {
    const layers = layersOf(doc);
    switch (op.op) {
      case "create": {
        const { parent, ...fields } = op.layer;
        const place: Place = { parent, order: orderAt(doc, parent, op.index) };
        layers.set(op.layer.id, new Y.Map<unknown>([...docFields(fields), [PLACE, place]]));
        break;
      }
      case "update": {
        const m = layers.get(op.id)!;
        if (m.get("kind") === "component") {
          migrateInstance(m);
          updateInstance(m, op.patch, op.unset ?? []);
          break;
        }
        for (const [k, v] of Object.entries(op.patch)) m.set(k, v);
        for (const k of op.unset ?? []) m.delete(k);
        break;
      }
      case "move": {
        layers.get(op.id)!.set(PLACE, { parent: op.parent, order: orderAt(doc, op.parent, op.index, op.id) } satisfies Place);
        break;
      }
      case "reorder": {
        const parent = placeOf(layers, op.id, layers.get(op.id)!).parent;
        layers.get(op.id)!.set(PLACE, { parent, order: orderAt(doc, parent, op.index, op.id) } satisfies Place);
        break;
      }
      case "delete": {
        for (const id of [op.id, ...descendants(childIndex(doc), op.id)]) layers.delete(id);
      }
    }
  }, origin);
}

/**
 * Loads `canvas.json`'s scene (the `scene` key's value) into an empty doc, as one transaction. The file keeps order as
 * list order, so each parent's children get keys in that order and the scene reads back exactly as it was written.
 */
export function loadScene(doc: Y.Doc, json: unknown, origin?: unknown): void {
  const scene = sceneFromJson(json);
  migrateScene(doc);
  const layers = layersOf(doc);
  doc.transact(() => {
    // Into a doc that already has layers, each one goes through the op (checked, appended after what is there).
    if (layers.size) {
      for (const layer of sceneToJson(scene).layers) applyOp(doc, { op: "create", layer }, origin);
      return;
    }
    for (const ids of Object.values(scene.children)) {
      const orders = keysBetween(null, null, ids.length);
      ids.forEach((id, i) => {
        const { parent, ...fields } = scene.layers[id]!;
        layers.set(id, new Y.Map<unknown>([...docFields(fields), [PLACE, { parent, order: orders[i]! } satisfies Place]]));
      });
    }
  }, origin);
}

/** The doc's scene as `canvas.json` keeps it. */
export const saveScene = (doc: Y.Doc): SceneJson => sceneToJson(readScene(doc));

/** An undo stack for one person's ops (the ones made with `origin`); a teammate's ops are not undone by it. */
export const sceneUndo = (doc: Y.Doc, origin: unknown): Y.UndoManager =>
  new Y.UndoManager([layersOf(doc)], { trackedOrigins: new Set([origin]), captureTimeout: 0 });
