/**
 * A drawing the agent made from the one in the message: a copy of it with the agent's changes, beside the original,
 * which stays as it was.
 */
import {
  applySceneOp,
  applySceneOps,
  descendants,
  type DrawingAnswer,
  type DrawnAddition,
  type DrawnChange,
  type Layer,
  type LayerPatch,
  NOTE_COLORS,
  type Scene,
  SceneError,
  type SceneOp,
} from "@inspa/protocol";
import { duplicateOps } from "./arrange.js";
import { createFor, newLayerId, pencilOp, type Pt, type Rect } from "./draw.js";
import { unionBox } from "./gesture.js";
import { drawnIds } from "./message.js";
import { linePatch } from "./stroke.js";

export interface MadeDrawing {
  drawing: DrawingAnswer;
  /** The drawings it was made from. */
  from: string[];
}
export const DRAWING_MADE_EVENT = "inspa:drawing-made";
/** The agent answered the message `prompt` with a drawing: the canvas puts it on. */
export const announceDrawing = (prompt: string, drawing: DrawingAnswer): boolean =>
  window.dispatchEvent(new CustomEvent<MadeDrawing>(DRAWING_MADE_EVENT, { detail: { drawing, from: drawnIds(prompt) } }));

/** How far the new drawing is from the one it came from, and from what is already there. */
const GAP = 80;

const ORIGIN: Pt = { x: 0, y: 0 };
const noteColor = (c: string | undefined) => NOTE_COLORS.find((n) => n === c?.toLowerCase());
const points = (at: readonly (readonly [number, number])[]): Pt[] => at.map(([x, y]) => ({ x, y }));

/** What `c` says of `l`, as a patch. A line's points are in its parent's coordinates. */
function patchOf(l: Layer, c: Omit<DrawnChange, "id">): LayerPatch {
  const patch: LayerPatch = {};
  if (c.name) patch.name = c.name;
  const box = { ...l.box, x: c.x ?? l.box.x, y: c.y ?? l.box.y, w: c.w ?? l.box.w, h: c.h ?? l.box.h };
  if (c.x !== undefined || c.y !== undefined || c.w !== undefined || c.h !== undefined) patch.box = box;
  if (l.kind === "line" || l.kind === "arrow") {
    const [a, b] = points(c.points ?? []);
    if (a && b) Object.assign(patch, linePatch(a, b, ORIGIN));
  } else if (l.kind === "pencil" && c.points?.length) {
    const op = pencilOp(points(c.points), null, ORIGIN);
    if (op?.op === "create" && op.layer.kind === "pencil") Object.assign(patch, { box: op.layer.box, points: op.layer.points });
  }
  if ("points" in l && !patch.points && patch.box) {
    const [kx, ky] = [box.w / (l.box.w || 1), box.h / (l.box.h || 1)];
    patch.points = l.points.map(([x, y]) => [x * kx, y * ky]);
  }
  if (c.text !== undefined && "text" in l) patch.text = c.text;
  if (l.kind === "text") {
    if (c.color) patch.color = { value: c.color };
    if (c.fontSize) patch.typeStyle = { value: `${c.fontSize}px` };
    if (c.bold !== undefined) patch.bold = c.bold;
    // Words that change length: the box they were measured in no longer fits them.
    if (c.w === undefined && (c.text !== undefined || c.fontSize) && l.sizing?.w !== "fixed") patch.sizing = { w: "hug", h: "hug" };
  }
  if (l.kind === "note" && noteColor(c.color ?? c.fill)) patch.color = noteColor(c.color ?? c.fill);
  if (l.kind === "component" && c.props) patch.props = { ...l.props, ...c.props };
  const style = {
    ...(c.fill ? { fill: { value: c.fill } } : {}),
    ...(c.stroke ? { stroke: { value: c.stroke } } : {}),
    ...(c.strokeWidth !== undefined ? { strokeWidth: c.strokeWidth } : {}),
    ...(c.radius !== undefined ? { radius: { value: String(c.radius) } } : {}),
    ...(c.opacity !== undefined ? { opacity: c.opacity } : {}),
  };
  if (Object.keys(style).length && l.kind !== "note") patch.style = { ...l.style, ...style };
  return patch;
}

/** A new part, in `parent`'s coordinates. */
function partOf(a: DrawnAddition, id: string, parent: string | null): Layer | null {
  if ((a.kind === "line" || a.kind === "arrow" || a.kind === "pencil") && !a.points && a.w === undefined) return null;
  const at = { x: a.x ?? 0, y: a.y ?? 0 };
  const path = a.points ? points(a.points) : [at, { x: at.x + (a.w ?? 0), y: at.y + (a.h ?? 0) }];
  const op = a.kind === "pencil" ? pencilOp(path, parent, ORIGIN, id) : createFor(a.kind, at, at, parent, ORIGIN, id);
  if (op?.op !== "create") return null;
  const { layer } = op;
  // A shape asked for in a fill alone has no outline.
  const plain = (a.kind === "rect" || a.kind === "ellipse") && a.fill && !a.stroke ? { ...layer, style: {} } : layer;
  const { points: _used, ...rest } = a;
  const said =
    "points" in layer ? { ...rest, x: undefined, y: undefined, w: undefined, h: undefined, points: path.map((p): [number, number] => [p.x, p.y]) } : rest;
  return { ...plain, ...patchOf(plain, said), ...(a.kind === "text" && a.w !== undefined ? { sizing: { w: "fixed", h: "hug" } } : {}) } as Layer;
}

/** How far right `box` has to go to be clear of `others`. */
function clearOf(box: Rect, others: readonly Rect[]): number {
  let dx = 0;
  for (let i = 0; i <= others.length; i++) {
    const x = box.x + dx;
    const hit = others.find((o) => x < o.x + o.w + GAP / 2 && x + box.w + GAP / 2 > o.x && box.y < o.y + o.h && box.y + box.h > o.y);
    if (!hit) break;
    dx = hit.x + hit.w + GAP - box.x;
  }
  return Math.round(dx);
}

/**
 * The ops that put the agent's drawing on the canvas, and the new top-level layers. `from`: the drawings the message
 * had. `pages`: what else is on the canvas. What names a layer that isn't there, or makes no sense, is left out.
 */
export function redrawOps(scene: Scene, from: readonly string[], answer: DrawingAnswer, pages: readonly Rect[] = []): { ops: SceneOp[]; ids: string[] } {
  const there = from.filter((id) => scene.layers[id]);
  const dup = duplicateOps(scene, there, ORIGIN);
  let next = applySceneOps(scene, dup.ops);
  const attempt = (op: SceneOp): void => {
    try {
      next = applySceneOp(next, op);
    } catch (e) {
      if (!(e instanceof SceneError)) throw e;
    }
  };
  const own = new Map(dup.copies);
  for (const id of answer.remove) if (own.has(id)) attempt({ op: "delete", id: own.get(id)! });
  for (const { id, ...c } of answer.change) {
    const l = next.layers[own.get(id) ?? ""];
    if (l) attempt({ op: "update", id: l.id, patch: patchOf(l, c) });
  }
  for (const a of answer.add) if (a.id && !own.has(a.id)) own.set(a.id, newLayerId());
  const made = new Set(dup.copies.values());
  for (const a of answer.add) {
    const id = a.id && !made.has(own.get(a.id)!) ? own.get(a.id)! : newLayerId();
    const layer = partOf(a, id, (a.in && next.layers[own.get(a.in) ?? ""]?.id) || null);
    if (!layer) continue;
    made.add(id);
    const [f, t] = [own.get(a.from ?? ""), own.get(a.to ?? "")];
    attempt({
      op: "create",
      layer: { ...layer, ...(f && layer.kind !== "note" ? { from: f } : {}), ...(t && layer.kind !== "note" ? { to: t } : {}) } as Layer,
    });
  }
  const ids = (next.children[""] ?? []).filter((id) => made.has(id));
  if (!ids.length) return { ops: [], ids };
  const others = [...(scene.children[""] ?? []).flatMap((id) => (scene.layers[id]!.hidden ? [] : [unionBox(scene, [id])])), ...pages];
  const dx = clearOf(unionBox(next, ids), others);
  const ops = ids.flatMap((root) =>
    [root, ...descendants(next, root)].map((id): SceneOp => {
      const { used: _used, ...l } = next.layers[id]!;
      return { op: "create", layer: (id === root ? { ...l, box: { ...l.box, x: l.box.x + dx } } : l) as Layer };
    }),
  );
  return { ops, ids };
}
