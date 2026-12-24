/**
 * The draft scene (master doc › E16 "Draw anywhere", DR-1; Decisions › "Drafts are drawn"): a draft is a tree of
 * layers drawn anywhere on the canvas, stored in the canvas document, not a file per drop. Frames, shapes, text, pen
 * paths, images, component instances and notes are all layers with one box, one style and one tree.
 *
 * What sits inside a top-level frame becomes UI on Make it real; what sits outside (and notes and pencil marks
 * anywhere) is canvas-only (`isCanvasOnly`). Every change is one `SceneOp` (create, update, move, reorder, delete);
 * `applySceneOp` is the pure reducer both the editor's Yjs binding and the draft host (DR-7) agree with.
 *
 * The scene is saved as readable JSON in `canvas.json` (`sceneToJson` / `sceneFromJson`): a flat list, parents before
 * children, siblings in z-order (back to front), each layer naming its `parent`.
 */
import { z } from "zod";

export const SCENE_VERSION = 1;

/** A colour, size or shadow: a design-system token first, a raw value allowed (the inspector marks it off-token). */
export const ValueRefSchema = z.union([z.object({ token: z.string().min(1) }), z.object({ value: z.string() })]);
export type ValueRef = z.infer<typeof ValueRefSchema>;

/** A link target the host may render: http(s), mailto, or a relative path ("/a", "./a", "../a", "#a"). Never javascript: or data:. */
export const isSafeHref = (s: string): boolean => /^(https?:\/\/[^\s/]+[^\s]*|mailto:[^\s@]+@[^\s@]+|(\.{0,2}\/(?!\/)|#)[^\s]*)$/i.test(s);

export const BoxSchema = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number().nonnegative(),
  h: z.number().nonnegative(),
  rotation: z.number().optional(),
});
export type Box = z.infer<typeof BoxSchema>;

export const StyleSchema = z.object({
  fill: ValueRefSchema.optional(),
  stroke: ValueRefSchema.optional(),
  strokeWidth: z.number().nonnegative().optional(),
  radius: ValueRefSchema.optional(),
  shadow: ValueRefSchema.optional(),
  opacity: z.number().min(0).max(1).optional(),
});
export type Style = z.infer<typeof StyleSchema>;

/** Free layout: how a child follows its frame when the frame resizes (DR-5). */
export const ConstraintSchema = z.object({
  h: z.enum(["left", "right", "center", "stretch", "scale"]).default("left"),
  v: z.enum(["top", "bottom", "center", "stretch", "scale"]).default("top"),
});
export type Constraint = z.infer<typeof ConstraintSchema>;

export const SizingSchema = z.enum(["fixed", "hug", "fill"]);
export type Sizing = z.infer<typeof SizingSchema>;

/** A frame's layout: Free (children where drawn), Stack (a row or column) or Grid. */
export const LayoutSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("free") }),
  z.object({
    mode: z.literal("stack"),
    direction: z.enum(["row", "column"]),
    gap: ValueRefSchema.optional(),
    padding: ValueRefSchema.optional(),
    align: z.enum(["start", "center", "end", "stretch"]).optional(),
    wrap: z.boolean().optional(),
  }),
  z.object({
    mode: z.literal("grid"),
    /** Columns and rows as CSS track lists in fr or px ("1fr 1fr", "120px 1fr"). */
    columns: z.string(),
    rows: z.string().optional(),
    gap: ValueRefSchema.optional(),
  }),
]);
export type Layout = z.infer<typeof LayoutSchema>;

export const NOTE_COLORS = ["yellow", "blue", "green", "pink", "grey"] as const;

/** What every layer has. `parent` is another layer's id, or null for a layer drawn straight on the canvas. */
const base = {
  id: z.string().min(1),
  name: z.string().optional(),
  parent: z.string().min(1).nullable(),
  box: BoxSchema,
  style: StyleSchema.optional(),
  /** How this layer follows its frame (Free layout) and how it sizes inside a Stack or Grid. */
  constraints: ConstraintSchema.optional(),
  sizing: z.object({ w: SizingSchema, h: SizingSchema }).optional(),
  locked: z.boolean().optional(),
  hidden: z.boolean().optional(),
  /** It went to the agent with a message. */
  used: z.boolean().optional(),
  /** Forces canvas-only (an annotation drawn on a live frame); `isCanvasOnly` adds the rest. */
  canvasOnly: z.boolean().optional(),
};

const Point = z.tuple([z.number(), z.number()]);

export const LayerSchema = z.discriminatedUnion("kind", [
  z.object({ ...base, kind: z.literal("frame"), layout: LayoutSchema.optional(), clip: z.boolean().optional() }),
  z.object({ ...base, kind: z.literal("rect") }),
  z.object({ ...base, kind: z.literal("ellipse") }),
  /** A line or an arrow from `points[0]` to `points[1]`, in the layer's box. Outside frames an end can stick to a layer. */
  z.object({
    ...base,
    kind: z.enum(["line", "arrow"]),
    points: z.tuple([Point, Point]),
    from: z.string().optional(),
    to: z.string().optional(),
  }),
  /** A pen path: SVG path data (editable points, booleans) in the box's own coordinates. */
  z.object({ ...base, kind: z.literal("path"), d: z.string() }),
  /** A freehand mark: smoothed points. Never code on its own; "Make this" reads it. */
  z.object({ ...base, kind: z.literal("pencil"), points: z.array(Point) }),
  z.object({
    ...base,
    kind: z.literal("text"),
    text: z.string(),
    /** A type style from the system's type tokens ("Label", "Body"). */
    typeStyle: ValueRefSchema.optional(),
    color: ValueRefSchema.optional(),
    // shortcut: whole-layer styling, no per-range rich runs; upgrade when text needs mixed styles inside one layer.
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    underline: z.boolean().optional(),
    align: z.enum(["left", "center", "right"]).optional(),
    /** One list item per line of `text`. */
    listStyle: z.enum(["none", "bullet", "number"]).optional(),
    /** Where the whole layer links to: http(s), mailto or a relative path. */
    href: z.string().refine(isSafeHref, "href must be http(s), mailto or relative").optional(),
  }),
  z.object({ ...base, kind: z.literal("image"), src: z.string(), alt: z.string().optional() }),
  /** An instance of a project component, or of the wireframe kit when no repo is linked (DR-6). */
  z.object({
    ...base,
    kind: z.literal("component"),
    component: z.string().min(1),
    /** Where the component comes from: a project file, or the kit ("@inspa/kit/wireframe"). */
    from: z.string().optional(),
    props: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    ...base,
    kind: z.literal("note"),
    text: z.string(),
    color: z.enum(NOTE_COLORS).optional(),
    /** How much bigger than usual its words are: a note written from far away. */
    scale: z.number().positive().optional(),
    author: z.string().optional(),
    /** ISO time the note was written. */
    at: z.string().optional(),
    /** The layer an arrow from this note points at. */
    link: z.string().optional(),
  }),
]);
export type Layer = z.infer<typeof LayerSchema>;
export type LayerKind = Layer["kind"];

/** The scene: every layer by id, and each parent's children back to front (`""` is the canvas itself). */
export interface Scene {
  layers: Record<string, Layer>;
  children: Record<string, string[]>;
}

export const ROOT = "";
export const emptyScene = (): Scene => ({ layers: {}, children: { [ROOT]: [] } });
const key = (parent: string | null) => parent ?? ROOT;

/** Fields an `update` may change: everything but the id and the kind (a different kind is a new layer). */
export type LayerPatch = Record<string, unknown>;
const IMMUTABLE = new Set(["id", "kind", "parent"]);

export const SceneOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("create"), layer: LayerSchema, index: z.number().int().nonnegative().optional() }),
  /** `patch` sets fields (parent and kind are not patchable: use `move`); `unset` removes optional ones. */
  z.object({
    op: z.literal("update"),
    id: z.string().min(1),
    patch: z.record(z.string(), z.unknown()),
    unset: z.array(z.string()).optional(),
  }),
  z.object({
    op: z.literal("move"),
    id: z.string().min(1),
    parent: z.string().min(1).nullable(),
    index: z.number().int().nonnegative().optional(),
  }),
  z.object({ op: z.literal("reorder"), id: z.string().min(1), index: z.number().int().nonnegative() }),
  /** Deletes the layer and everything under it. */
  z.object({ op: z.literal("delete"), id: z.string().min(1) }),
]);
export type SceneOp = z.infer<typeof SceneOpSchema>;

export class SceneError extends Error {}

/** Ids under `id` (not including it), parents before children. */
export function descendants(scene: Scene, id: string): string[] {
  const out: string[] = [];
  const walk = (p: string) => {
    for (const c of scene.children[p] ?? []) {
      out.push(c);
      walk(c);
    }
  };
  walk(id);
  return out;
}

/** The layer an arrow, note link or constraint may not point back into: moving a layer under itself is a cycle. */
const isUnder = (scene: SceneLookup, id: string, ancestor: string): boolean => {
  for (let p = scene.layers[id]?.parent ?? null; p; p = scene.layers[p]?.parent ?? null) if (p === ancestor) return true;
  return false;
};

/** A layer's top-left in the canvas: its box plus every parent's. */
export function absoluteOrigin(scene: SceneLookup, parent: string | null): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (let l = parent ? scene.layers[parent] : undefined; l; l = l.parent ? scene.layers[l.parent] : undefined) {
    x += l.box.x;
    y += l.box.y;
  }
  return { x, y };
}

/**
 * The scene's invariants an op is held to before it is checked: a note is always top level (it is a note on the canvas, never
 * part of a frame). A note created or moved into a frame is made top level instead, where it sits on the canvas: its box
 * becomes absolute. Every implementation of the ops calls this first.
 */
export function normalizeSceneOp(scene: SceneLookup, op: SceneOp): SceneOp {
  if (op.op === "create" && op.layer.kind === "note" && op.layer.parent !== null) {
    const o = absoluteOrigin(scene, op.layer.parent);
    return { ...op, layer: { ...op.layer, parent: null, box: { ...op.layer.box, x: op.layer.box.x + o.x, y: op.layer.box.y + o.y } } };
  }
  if (op.op === "move" && op.parent !== null && scene.layers[op.id]?.kind === "note") return { ...op, parent: null };
  return op;
}

const clamp = (i: number | undefined, len: number) => (i === undefined ? len : Math.min(i, len));

/** Checks an op against a scene and throws `SceneError`; every implementation of the ops calls it first. */
export function checkSceneOp(scene: SceneLookup, op: SceneOp): void {
  switch (op.op) {
    case "create":
      if (scene.layers[op.layer.id]) throw new SceneError(`layer ${op.layer.id} exists`);
      if (op.layer.parent !== null && !scene.layers[op.layer.parent]) throw new SceneError(`no parent ${op.layer.parent}`);
      if (op.layer.parent !== null && scene.layers[op.layer.parent]?.kind !== "frame") throw new SceneError(`${op.layer.parent} is not a frame`);
      return;
    case "update": {
      const l = scene.layers[op.id];
      if (!l) throw new SceneError(`no layer ${op.id}`);
      for (const k of [...Object.keys(op.patch), ...(op.unset ?? [])]) if (IMMUTABLE.has(k)) throw new SceneError(`${k} can't be updated`);
      if (!LayerSchema.safeParse({ ...withoutKeys(l, op.unset), ...op.patch }).success) throw new SceneError(`patch makes ${op.id} invalid`);
      return;
    }
    case "move": {
      if (!scene.layers[op.id]) throw new SceneError(`no layer ${op.id}`);
      if (op.parent !== null) {
        if (scene.layers[op.parent]?.kind !== "frame") throw new SceneError(`${op.parent} is not a frame`);
        if (op.parent === op.id || isUnder(scene, op.parent, op.id)) throw new SceneError("a layer can't go under itself");
      }
      return;
    }
    case "reorder":
    case "delete":
      if (!scene.layers[op.id]) throw new SceneError(`no layer ${op.id}`);
  }
}

const withoutKeys = (l: object, keys: readonly string[] = []) => Object.fromEntries(Object.entries(l).filter(([k]) => !keys.includes(k)));

/** The one thing the checks read: layers by id. The Yjs binding passes a view over its doc, so no op reads the whole scene. */
export interface SceneLookup {
  layers: Record<string, Layer | undefined>;
}

/** Applies one op to a scene this call owns (a copy), in place. Child lists are copied when they change, so a list a
 * caller kept from an earlier scene is never changed. */
function applyMut(scene: Scene, rawOp: SceneOp): void {
  const op = normalizeSceneOp(scene, rawOp);
  checkSceneOp(scene, op);
  const { layers, children } = scene;
  const detach = (id: string) => {
    const k = key(layers[id]!.parent);
    children[k] = (children[k] ?? []).filter((c) => c !== id);
  };
  const attach = (id: string, parent: string | null, index?: number) => {
    const k = key(parent);
    const list = [...(children[k] ?? [])];
    list.splice(clamp(index, list.length), 0, id);
    children[k] = list;
  };
  switch (op.op) {
    case "create":
      layers[op.layer.id] = op.layer;
      attach(op.layer.id, op.layer.parent, op.index);
      break;
    case "update":
      layers[op.id] = LayerSchema.parse({ ...withoutKeys(layers[op.id]!, op.unset), ...op.patch });
      break;
    case "move":
      detach(op.id);
      layers[op.id] = { ...layers[op.id]!, parent: op.parent };
      attach(op.id, op.parent, op.index);
      break;
    case "reorder":
      detach(op.id);
      attach(op.id, layers[op.id]!.parent, op.index);
      break;
    case "delete": {
      const gone = [op.id, ...descendants(scene, op.id)];
      detach(op.id);
      for (const id of gone) {
        delete layers[id];
        delete children[id];
      }
    }
  }
}

const copy = (scene: Scene): Scene => ({ layers: { ...scene.layers }, children: { ...scene.children } });

/** Applies one op and returns the new scene (the input is not changed). Throws `SceneError` for an invalid op. */
export function applySceneOp(scene: Scene, op: SceneOp): Scene {
  const next = copy(scene);
  applyMut(next, op);
  return next;
}

/** Applies ops in order with one copy of the scene, not one per op; on an invalid op nothing is returned (it throws). */
export function applySceneOps(scene: Scene, ops: readonly SceneOp[]): Scene {
  const next = copy(scene);
  for (const op of ops) applyMut(next, op);
  return next;
}

/** True for what never reaches code: notes and pencil marks anywhere, a layer flagged canvas-only (or under one), and
 * anything not inside a top-level frame. */
export function isCanvasOnly(scene: Scene, id: string): boolean {
  let top = false;
  for (let l = scene.layers[id]; l; l = l.parent ? scene.layers[l.parent] : undefined) {
    if (l.kind === "note" || l.kind === "pencil" || l.canvasOnly) return true;
    top = l.kind === "frame" && l.parent === null;
  }
  return !top;
}

/** The scene as `canvas.json` keeps it: a list in tree order, back to front, with a version. */
export const SceneJsonSchema = z.object({ version: z.literal(SCENE_VERSION), layers: z.array(LayerSchema) });
export type SceneJson = z.infer<typeof SceneJsonSchema>;

const HEAD = ["id", "kind", "name", "parent", "box"];
/** Identity and place first, the rest alphabetical: the same layer is the same text whoever wrote it (Yjs keeps keys unordered). */
const canonical = (l: Layer): Layer =>
  Object.fromEntries(Object.entries(l).sort(([a], [b]) => (HEAD.indexOf(a) + 1 || 99) - (HEAD.indexOf(b) + 1 || 99) || a.localeCompare(b))) as Layer;

export const sceneToList = (scene: Scene): Layer[] => descendants(scene, ROOT).map((id) => canonical(scene.layers[id]!));

export const sceneToJson = (scene: Scene): SceneJson => ({ version: SCENE_VERSION, layers: sceneToList(scene) });

/** Reads `canvas.json`'s scene; throws `SceneError` for a bad file (a repeated id, a missing parent, a cycle). */
export function sceneFromJson(json: unknown): Scene {
  const parsed = SceneJsonSchema.safeParse(json);
  if (!parsed.success) throw new SceneError(`bad scene: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  // Parents before children is how it is written; accept any order by applying in rounds.
  let rest = parsed.data.layers;
  const scene = emptyScene();
  while (rest.length) {
    const next = rest.filter((l) => l.parent !== null && !scene.layers[l.parent]);
    const later = new Set(next);
    const now = rest.filter((l) => !later.has(l));
    if (!now.length) throw new SceneError(`layer ${next[0]!.id} has no parent ${next[0]!.parent}`);
    for (const layer of now) applyMut(scene, { op: "create", layer });
    rest = next;
  }
  return scene;
}
