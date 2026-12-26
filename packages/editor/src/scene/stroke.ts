/** Lines on the canvas: how a freehand stroke is smoothed and drawn, where a line's ends are, and what an arrow sticks to. */
import type { Layer, Scene, SceneOp } from "@inspa/protocol";
import { applySceneOps } from "@inspa/protocol";
import { absOrigin, centreOf, GROUP_NAME, hitTest, turn, type Pt, type Rect } from "./draw.js";

type Points = readonly (readonly [number, number])[];
type Line = Extract<Layer, { kind: "line" | "arrow" }>;
const isLine = (l: Layer | undefined): l is Line => l?.kind === "line" || l?.kind === "arrow";

const n = (v: number) => Math.round(v * 10) / 10;

/** The svg path of a freehand stroke: a curve through the middles of its points. One point is a dot. */
export function strokePath(pts: Points): string {
  const [first, ...rest] = pts;
  if (!first) return "";
  const last = rest.at(-1) ?? first;
  let d = `M${n(first[0])} ${n(first[1])}`;
  for (let i = 0; i < rest.length - 1; i++) {
    const [x, y] = rest[i]!;
    const [x2, y2] = rest[i + 1]!;
    d += `Q${n(x)} ${n(y)} ${n((x + x2) / 2)} ${n((y + y2) / 2)}`;
  }
  return `${d}L${n(last[0])} ${n(last[1])}`;
}

/** Takes the hand's jitter out of a stroke; the ends stay where they were put. */
export function steady(pts: readonly Pt[]): Pt[] {
  return pts.map((p, i) => {
    const a = pts[i - 1];
    const b = pts[i + 1];
    return a && b ? { x: (a.x + 2 * p.x + b.x) / 4, y: (a.y + 2 * p.y + b.y) / 4 } : p;
  });
}

/** The points of a straight run from `a` to `b`, `step` apart, `a` left out: close together, so the curve keeps its corner. */
export function straight(a: Pt, b: Pt, step: number): Pt[] {
  const k = Math.min(400, Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step)));
  return Array.from({ length: k }, (_, i) => ({ x: a.x + ((b.x - a.x) * (i + 1)) / k, y: a.y + ((b.y - a.y) * (i + 1)) / k }));
}

/** `b` moved so the line from `a` runs at the nearest 15°. */
export function snapAngle(a: Pt, b: Pt): Pt {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const by = Math.PI / 12;
  const t = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / by) * by;
  return { x: a.x + len * Math.cos(t), y: a.y + len * Math.sin(t) };
}

/** Where a line's two ends are on the canvas. */
export function lineEnds(scene: Scene, l: Line): [Pt, Pt] {
  const o = absOrigin(scene, l.id);
  const c = centreOf({ ...l.box, ...o });
  return l.points.map(([x, y]) => turn({ x: o.x + x, y: o.y + y }, c, l.box.rotation ?? 0)) as [Pt, Pt];
}

/** The box and points of a line from `a` to `b` on the canvas, in a parent whose corner is `origin`. */
export function linePatch(a: Pt, b: Pt, origin: Pt): Pick<Line, "box" | "points"> {
  const x = Math.round(Math.min(a.x, b.x) - origin.x);
  const y = Math.round(Math.min(a.y, b.y) - origin.y);
  const at = (p: Pt): [number, number] => [n(p.x - origin.x - x), n(p.y - origin.y - y)];
  return {
    box: { x, y, w: Math.max(1, Math.round(Math.abs(a.x - b.x))), h: Math.max(1, Math.round(Math.abs(a.y - b.y))) },
    points: [at(a), at(b)],
  };
}

const boxOf = (scene: Scene, id: string): Rect => ({ ...absOrigin(scene, id), w: scene.layers[id]!.box.w, h: scene.layers[id]!.box.h });

/** How close to a drawn screen's edge an arrow's end sticks to it, in screen px: further in, it points at what is there. */
const EDGE = 24;

/** The drawn thing an arrow's end at `p` sticks to, if any: never what both its ends are in. */
export function stickTo(scene: Scene, p: Pt, other: Pt, zoom: number, skip?: string): string | null {
  const id = hitTest(scene, p, null, { x: 0, y: 0 }, 0, false, false, (l) => l === skip);
  const l = id ? scene.layers[id] : undefined;
  if (!l || isLine(l) || l.kind === "pencil" || l.kind === "path") return null;
  const b = boxOf(scene, l.id);
  const inside = (q: Pt, by = 0) => q.x > b.x + by && q.x < b.x + b.w - by && q.y > b.y + by && q.y < b.y + b.h - by;
  if (inside(other)) return null;
  return l.kind === "frame" && l.name !== GROUP_NAME && inside(p, EDGE / zoom) ? null : l.id;
}

/** Room between an arrow's end and what it sticks to. */
const GAP = 6;

/** Where the line from the middle of `id` towards `to` leaves it. */
function edgeOf(scene: Scene, id: string, to: Pt): Pt {
  const l = scene.layers[id]!;
  const b = boxOf(scene, id);
  const c = centreOf(b);
  const rot = l.box.rotation ?? 0;
  const p = turn(to, c, -rot);
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  if (!dx && !dy) return c;
  const [rx, ry] = [b.w / 2 + GAP, b.h / 2 + GAP];
  const k = l.kind === "ellipse" ? 1 / Math.hypot(dx / rx, dy / ry) : Math.min(dx ? rx / Math.abs(dx) : Infinity, dy ? ry / Math.abs(dy) : Infinity);
  return k >= 1 ? to : turn({ x: c.x + dx * k, y: c.y + dy * k }, c, rot);
}

/** `ops` on `scene`, unchecked where they only change layers: what a gesture shows on every frame. */
export function preview(scene: Scene, ops: readonly SceneOp[]): Scene {
  if (!ops.length) return scene;
  if (!ops.every((o) => o.op === "update" && !o.unset?.length)) return applySceneOps(scene, ops);
  const layers = { ...scene.layers };
  for (const o of ops) if (o.op === "update" && layers[o.id]) layers[o.id] = { ...layers[o.id]!, ...o.patch } as Layer;
  return { ...scene, layers };
}

/**
 * `ops` with what they do to the arrows that stick to something: an arrow follows what its ends are on, and one moved away
 * by itself lets go.
 */
export function withArrows(scene: Scene, ops: readonly SceneOp[]): SceneOp[] {
  const out = [...ops];
  if (!Object.values(scene.layers).some((l) => isLine(l) && (l.from || l.to)) && !ops.some((o) => o.op === "create" && isLine(o.layer))) return out;
  const moved = new Set<string>();
  const placed = new Set<string>();
  for (const o of ops)
    if (o.op === "update" && o.patch.box) {
      moved.add(o.id);
      if ("from" in o.patch || "to" in o.patch || o.unset?.some((k) => k === "from" || k === "to")) placed.add(o.id);
    }
  const next = preview(scene, ops);
  const went = (id: string) => {
    for (let l: Layer | undefined = next.layers[id]; l; l = l.parent ? next.layers[l.parent] : undefined) if (moved.has(l.id)) return true;
    return false;
  };
  for (const l of Object.values(next.layers)) {
    if (!isLine(l)) continue;
    const unset: string[] = [];
    const on = (key: "from" | "to") => {
      const id = l[key];
      if (!id || !next.layers[id]) return undefined;
      if (moved.has(l.id) && !placed.has(l.id) && !went(id)) {
        unset.push(key);
        return undefined;
      }
      return id;
    };
    const from = on("from");
    const to = on("to");
    if (!from && !to) {
      if (unset.length) out.push({ op: "update", id: l.id, patch: {}, unset });
      continue;
    }
    const [a, b] = lineEnds(next, l);
    const mid = (id: string) => centreOf(boxOf(next, id));
    const a2 = from ? edgeOf(next, from, to ? mid(to) : b) : a;
    const b2 = to ? edgeOf(next, to, from ? mid(from) : a) : b;
    const near = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y) < 1.5;
    if (near(a, a2) && near(b, b2) && !unset.length) continue;
    const at = linePatch(a2, b2, l.parent ? absOrigin(next, l.parent) : { x: 0, y: 0 });
    out.push({ op: "update", id: l.id, patch: { ...at }, ...(unset.length ? { unset } : {}) });
  }
  return out;
}

/** Copied arrows stick to the copies of what the originals did, and to nothing that was not copied. */
export function restick(ops: readonly SceneOp[], copies: ReadonlyMap<string, string>): SceneOp[] {
  return ops.map((o) => {
    if (o.op !== "create" || !isLine(o.layer) || !(o.layer.from || o.layer.to)) return o;
    const { from, to, ...rest } = o.layer;
    const f = from && copies.get(from);
    const t = to && copies.get(to);
    return { ...o, layer: { ...rest, ...(f ? { from: f } : {}), ...(t ? { to: t } : {}) } as Layer };
  });
}
