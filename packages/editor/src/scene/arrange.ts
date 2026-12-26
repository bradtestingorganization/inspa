/**
 * Arrange commands on drawn layers (master doc › PM-Specs-WF › WF-3, E16 › DR-4): align (6), distribute (2), z-order
 * (4), group and ungroup, duplicate. Each is a pure function from the scene and the picked ids to the scene ops that do
 * it; the caller runs them in one transaction, so each command is one undo step.
 *
 * Positions are compared on the canvas (a layer's box plus its parents'), and each layer moves by a delta in its own
 * parent's coordinates, so layers in different frames align too. A group is a frame with no fill and no stroke named
 * "Group" (the scene has only frames as parents), sized to what it holds.
 */
import type { Layer, Scene, SceneOp } from "@inspa/protocol";
import { absOrigin, GROUP_NAME, newLayerId, type Rect } from "./draw.js";
import { restick } from "./stroke.js";

export type AlignEdge = "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom";
export type Axis = "h" | "v";
export type ZMove = "front" | "forward" | "backward" | "back";

/** The ids that are still in the scene, in the order given, without duplicates. */
const live = (scene: Scene, ids: readonly string[]) => [...new Set(ids)].filter((id) => scene.layers[id]);

/** A layer's box on the canvas. */
export function canvasBox(scene: Scene, id: string): Rect {
  const l = scene.layers[id]!;
  const o = absOrigin(scene, id);
  return { x: o.x, y: o.y, w: l.box.w, h: l.box.h };
}

/** The smallest box around `rects`. */
export function bounds(rects: readonly Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y };
}

const moveBy = (l: Layer, dx: number, dy: number): SceneOp[] =>
  dx || dy ? [{ op: "update", id: l.id, patch: { box: { ...l.box, x: Math.round(l.box.x + dx), y: Math.round(l.box.y + dy) } } }] : [];

/**
 * Align the picked layers to one edge or centre of the box around them. A single layer aligns to its frame (the canvas
 * has no edge, so a top-level layer alone does nothing). Locked layers stay put.
 */
export function alignOps(scene: Scene, ids: readonly string[], edge: AlignEdge): SceneOp[] {
  const picked = live(scene, ids);
  if (!picked.length) return [];
  let target: Rect;
  if (picked.length === 1) {
    const parent = scene.layers[picked[0]!]!.parent;
    if (!parent) return [];
    target = canvasBox(scene, parent);
  } else target = bounds(picked.map((id) => canvasBox(scene, id)));
  return picked.flatMap((id) => {
    const l = scene.layers[id]!;
    if (l.locked) return [];
    const b = canvasBox(scene, id);
    switch (edge) {
      case "left":
        return moveBy(l, target.x - b.x, 0);
      case "right":
        return moveBy(l, target.x + target.w - (b.x + b.w), 0);
      case "hcenter":
        return moveBy(l, target.x + target.w / 2 - (b.x + b.w / 2), 0);
      case "top":
        return moveBy(l, 0, target.y - b.y);
      case "bottom":
        return moveBy(l, 0, target.y + target.h - (b.y + b.h));
      case "vcenter":
        return moveBy(l, 0, target.y + target.h / 2 - (b.y + b.h / 2));
    }
  });
}

/**
 * Distribute three or more picked layers so the gaps between them are equal along `axis`; the first and last (by
 * position) stay where they are. Locked layers keep their place but still count.
 */
export function distributeOps(scene: Scene, ids: readonly string[], axis: Axis): SceneOp[] {
  const picked = live(scene, ids);
  if (picked.length < 3) return [];
  const at = (r: Rect) => (axis === "h" ? r.x : r.y);
  const size = (r: Rect) => (axis === "h" ? r.w : r.h);
  const items = picked.map((id) => ({ id, r: canvasBox(scene, id) })).sort((a, b) => at(a.r) - at(b.r) || a.id.localeCompare(b.id));
  const first = items[0]!.r;
  const last = items[items.length - 1]!.r;
  const span = at(last) + size(last) - at(first);
  const used = items.reduce((s, i) => s + size(i.r), 0);
  const gap = (span - used) / (items.length - 1);
  const ops: SceneOp[] = [];
  let pos = at(first) + size(first) + gap;
  for (const item of items.slice(1, -1)) {
    const l = scene.layers[item.id]!;
    if (!l.locked) {
      const d = pos - at(item.r);
      ops.push(...(axis === "h" ? moveBy(l, d, 0) : moveBy(l, 0, d)));
    }
    pos += size(item.r) + gap;
  }
  return ops;
}

/**
 * Move the picked layers in z-order among their siblings: to the front or back, or one step forward or backward
 * (past the next sibling that isn't picked). Picked layers keep their order among themselves.
 */
export function zOrderOps(scene: Scene, ids: readonly string[], move: ZMove): SceneOp[] {
  const picked = new Set(live(scene, ids));
  const byParent = new Map<string, string[]>();
  for (const id of picked) {
    const p = scene.layers[id]!.parent ?? "";
    byParent.set(p, [...(byParent.get(p) ?? []), id]);
  }
  const ops: SceneOp[] = [];
  for (const [parent] of byParent) {
    const before = scene.children[parent] ?? [];
    let after: string[];
    if (move === "front") after = [...before.filter((id) => !picked.has(id)), ...before.filter((id) => picked.has(id))];
    else if (move === "back") after = [...before.filter((id) => picked.has(id)), ...before.filter((id) => !picked.has(id))];
    else {
      after = [...before];
      const step = move === "forward" ? 1 : -1;
      const order = move === "forward" ? [...after.keys()].reverse() : [...after.keys()];
      for (const i of order) {
        const id = after[i]!;
        if (!picked.has(id)) continue;
        const j = i + step;
        if (j < 0 || j >= after.length || picked.has(after[j]!)) continue;
        after[i] = after[j]!;
        after[j] = id;
      }
    }
    ops.push(...reorderTo(before, after));
  }
  return ops;
}

/** Reorder ops that turn `before` into `after` (same ids), touching only the ids whose place changed. */
function reorderTo(before: readonly string[], after: readonly string[]): SceneOp[] {
  const ops: SceneOp[] = [];
  const cur = [...before];
  after.forEach((id, i) => {
    if (cur[i] === id) return;
    cur.splice(cur.indexOf(id), 1);
    cur.splice(i, 0, id);
    ops.push({ op: "reorder", id, index: i });
  });
  return ops;
}

/** True for a layer `ungroupOps` takes apart. */
export const isGroup = (l: Layer | undefined): boolean => !!l && l.kind === "frame" && l.name === GROUP_NAME;

/**
 * Group the picked layers: a new group frame in their parent, around them, at the topmost one's place, and each moved
 * in keeping its place on the canvas and its order. They must share a parent; notes never join a group.
 */
export function groupOps(scene: Scene, ids: readonly string[], id: string = newLayerId()): SceneOp[] {
  const picked = live(scene, ids).filter((i) => scene.layers[i]!.kind !== "note");
  if (!picked.length) return [];
  const parent = scene.layers[picked[0]!]!.parent;
  if (picked.some((i) => scene.layers[i]!.parent !== parent)) return [];
  const sibs = scene.children[parent ?? ""] ?? [];
  const inOrder = sibs.filter((s) => picked.includes(s));
  const top = Math.max(...inOrder.map((s) => sibs.indexOf(s)));
  const b = bounds(picked.map((i) => canvasBox(scene, i)));
  const o = parent ? absOrigin(scene, parent) : { x: 0, y: 0 };
  const box = { x: Math.round(b.x - o.x), y: Math.round(b.y - o.y), w: Math.round(b.w), h: Math.round(b.h) };
  const ops: SceneOp[] = [{ op: "create", layer: { id, kind: "frame", name: GROUP_NAME, parent, box, layout: { mode: "free" } }, index: top + 1 }];
  for (const kid of inOrder) {
    const l = scene.layers[kid]!;
    ops.push({ op: "move", id: kid, parent: id });
    ops.push({ op: "update", id: kid, patch: { box: { ...l.box, x: l.box.x - box.x, y: l.box.y - box.y } } });
  }
  return ops;
}

/** Ungroup each picked group: its children go to its parent at its place, keeping their place on the canvas; it goes. */
export function ungroupOps(scene: Scene, ids: readonly string[]): SceneOp[] {
  const ops: SceneOp[] = [];
  for (const gid of live(scene, ids)) {
    const g = scene.layers[gid]!;
    if (!isGroup(g)) continue;
    const sibs = scene.children[g.parent ?? ""] ?? [];
    let at = sibs.indexOf(gid);
    for (const kid of scene.children[gid] ?? []) {
      const l = scene.layers[kid]!;
      ops.push({ op: "move", id: kid, parent: g.parent, index: at++ });
      ops.push({ op: "update", id: kid, patch: { box: { ...l.box, x: l.box.x + g.box.x, y: l.box.y + g.box.y } } });
    }
    ops.push({ op: "delete", id: gid });
  }
  return ops;
}

/** The ids `duplicateOps` gave the copies of the picked layers, in the order picked. */
export interface Duplicated {
  ops: SceneOp[];
  ids: string[];
  /** Every layer's copy, by the original's id. */
  copies: ReadonlyMap<string, string>;
}

/**
 * Duplicate the picked layers (with everything inside them), each right above its original, offset by `offset` px, so
 * the copy is seen. Pass `{ x: 0, y: 0 }` for a copy in place (⌥-drag moves it after).
 */
export function duplicateOps(scene: Scene, ids: readonly string[], offset = { x: 10, y: 10 }, makeId: () => string = newLayerId): Duplicated {
  const picked = live(scene, ids);
  // A layer inside another picked one is copied with it, not twice.
  const covered = (id: string) => {
    for (let p = scene.layers[id]!.parent; p; p = scene.layers[p]?.parent ?? null) if (picked.includes(p)) return true;
    return false;
  };
  const roots = picked.filter((id) => !covered(id));
  const ops: SceneOp[] = [];
  const copies = new Map<string, string>();
  const copy = (id: string, parent: string | null, top: boolean, index?: number): string => {
    const l = scene.layers[id]!;
    const nid = makeId();
    copies.set(id, nid);
    const box = top ? { ...l.box, x: l.box.x + offset.x, y: l.box.y + offset.y } : l.box;
    ops.push({ op: "create", layer: { ...l, id: nid, parent, box } as Layer, ...(index !== undefined ? { index } : {}) });
    for (const kid of scene.children[id] ?? []) copy(kid, nid, false);
    return nid;
  };
  // Back to front within each parent, so each copy lands right above its original: the copies made before it in the same
  // parent sit below it and push it up one place each.
  const place = (id: string) => (scene.children[scene.layers[id]!.parent ?? ""] ?? []).indexOf(id);
  const made = new Map<string, string>();
  const done = new Map<string, number>();
  for (const id of [...roots].sort((a, b) => place(a) - place(b))) {
    const parent = scene.layers[id]!.parent;
    const k = parent ?? "";
    const n = done.get(k) ?? 0;
    made.set(id, copy(id, parent, true, place(id) + 1 + n));
    done.set(k, n + 1);
  }
  return { ops: restick(ops, copies), ids: roots.map((id) => made.get(id)!), copies };
}

/** Where a row dropped in the Layers panel lands relative to the row under it: above it, below it, or into it (a frame). */
export type TreeDrop = "above" | "below" | "inside";

/**
 * The ops of dragging layer `id` in the Layers panel onto the row of `target` (WF-3, DR-3): one atomic `move` (parent and
 * place in one op, WF-1) and, when the parent changes, a box rebased on the new parent so the layer keeps its place on the
 * canvas. The panel lists topmost first, so "above" a row is the next place up in its parent's children. A note stays on
 * the canvas (DR-13); a layer never goes under itself. Empty when nothing would change.
 */
export function treeDropOps(scene: Scene, id: string, target: string, where: TreeDrop): SceneOp[] {
  const l = scene.layers[id];
  const t = scene.layers[target];
  if (!l || !t || id === target) return [];
  let parent: string | null;
  let index: number | undefined;
  if (where === "inside") {
    if (t.kind !== "frame") return [];
    parent = target;
    index = undefined; // the top of the frame
  } else {
    parent = t.parent ?? null;
    const siblings = (scene.children[parent ?? ""] ?? []).filter((c) => c !== id);
    const at = siblings.indexOf(target);
    index = where === "above" ? at + 1 : at;
  }
  if (l.kind === "note") parent = null;
  // A frame can't go into itself or anything under it.
  for (let up = parent; up; up = scene.layers[up]?.parent ?? null) if (up === id) return [];
  const from = l.parent ?? null;
  const now = (scene.children[from ?? ""] ?? []).indexOf(id);
  if (parent === from && (index ?? (scene.children[from ?? ""] ?? []).length - 1) === now) return [];
  const ops: SceneOp[] = [{ op: "move", id, parent, ...(index !== undefined ? { index } : {}) }];
  if (parent !== from) {
    const abs = absOrigin(scene, id);
    const base = parent ? absOrigin(scene, parent) : { x: 0, y: 0 };
    ops.push({ op: "update", id, patch: { box: { ...l.box, x: Math.round(abs.x - base.x), y: Math.round(abs.y - base.y) } } });
  }
  return ops;
}

/** The ops of hiding or locking the layers `ids` (⇧⌘H, ⇧⌘L, the Layers row's eye and lock): all on if any is off, else all off. */
export function toggleFlagOps(scene: Scene, ids: readonly string[], flag: "hidden" | "locked"): SceneOp[] {
  const ls = live(scene, ids).map((id) => scene.layers[id]!);
  if (!ls.length) return [];
  const on = ls.some((l) => !l[flag]);
  return ls.map((l) => (on ? { op: "update", id: l.id, patch: { [flag]: true } } : { op: "update", id: l.id, patch: {}, unset: [flag] }));
}

/** The op of renaming a layer; an empty name goes back to its kind. */
export function renameOps(scene: Scene, id: string, name: string): SceneOp[] {
  const l = scene.layers[id];
  if (!l) return [];
  const n = name.trim();
  if ((l.name ?? "") === n) return [];
  return [n ? { op: "update", id, patch: { name: n } } : { op: "update", id, patch: {}, unset: ["name"] }];
}

/** What ⌘C holds: the scene as it was at the copy and the picked layers (a layer inside another picked one goes with it). */
export interface Clip {
  scene: Scene;
  ids: string[];
}

export function copyClip(scene: Scene, ids: readonly string[]): Clip | null {
  const picked = live(scene, ids);
  const covered = (id: string) => {
    for (let p = scene.layers[id]!.parent; p; p = scene.layers[p]?.parent ?? null) if (picked.includes(p)) return true;
    return false;
  };
  const roots = picked.filter((id) => !covered(id));
  return roots.length ? { scene, ids: roots } : null;
}

/**
 * Paste what ⌘C held (WF-3): each copied layer and everything in it, with new ids, on top of `into` (a frame), or of the
 * frame it came from when `into` is undefined (the canvas when that frame is gone), or of the canvas when `into` is null.
 * Between frames a layer keeps its place in the frame; onto the canvas it keeps its place on the canvas; from the canvas
 * into a frame it keeps its canvas place, pulled inside the frame. A note never goes into a frame (DR-13).
 */
export function pasteOps(scene: Scene, clip: Clip, into: string | null | undefined, makeId: () => string = newLayerId): Duplicated {
  const src = clip.scene;
  const ops: SceneOp[] = [];
  const ids: string[] = [];
  const copies = new Map<string, string>();
  const copy = (id: string, parent: string | null, box: Layer["box"]): string => {
    const l = src.layers[id]!;
    const nid = makeId();
    copies.set(id, nid);
    ops.push({ op: "create", layer: { ...l, id: nid, parent, box } as Layer });
    for (const kid of src.children[id] ?? []) copy(kid, nid, src.layers[kid]!.box);
    return nid;
  };
  const frame = (id: string | null | undefined) => (id && scene.layers[id]?.kind === "frame" ? id : null);
  for (const id of clip.ids) {
    const l = src.layers[id];
    if (!l) continue;
    const parent = l.kind === "note" ? null : frame(into === undefined ? l.parent : into);
    let box = l.box;
    if (parent === null) box = { ...l.box, ...absOrigin(src, id) };
    else if (l.parent === null) {
      const o = absOrigin(scene, parent);
      const f = scene.layers[parent]!.box;
      const clamp = (v: number, size: number, room: number) => Math.max(0, Math.min(v, Math.max(0, room - size)));
      box = { ...l.box, x: clamp(l.box.x - o.x, l.box.w, f.w), y: clamp(l.box.y - o.y, l.box.h, f.h) };
    }
    ids.push(copy(id, parent, box));
  }
  return { ops: restick(ops, copies), ids, copies };
}

/** Gives the layers `ids` the look of `from`: line, fill and see-through for shapes, colour and type for words. */
export function lookOps(scene: Scene, from: Layer, ids: readonly string[]): SceneOp[] {
  return live(scene, ids).flatMap((id): SceneOp[] => {
    const l = scene.layers[id]!;
    if (id === from.id) return [];
    if (l.kind === "note") return from.kind === "note" && from.color ? [{ op: "update", id, patch: { color: from.color } }] : [];
    if (l.kind === "text") {
      if (from.kind !== "text") return from.style?.stroke ? [{ op: "update", id, patch: { color: from.style.stroke } }] : [];
      const { color, typeStyle, bold, italic, underline, align } = from;
      const patch = Object.fromEntries(Object.entries({ color, typeStyle, bold, italic, underline, align }).filter(([, v]) => v !== undefined));
      return [{ op: "update", id, patch }];
    }
    if (from.kind === "text") return from.color ? [{ op: "update", id, patch: { style: { ...l.style, stroke: from.color } } }] : [];
    return from.kind === "note" || !from.style ? [] : [{ op: "update", id, patch: { style: from.style } }];
  });
}
