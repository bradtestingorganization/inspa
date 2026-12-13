/**
 * Drawing on a draft (E16 › DR-2): the tools, and the pure parts of using them: where a point lands in the scene, which
 * layer it hits, and the scene op a drag becomes. Positions are in the draft's own px (the frame's top-left is 0, 0).
 */
import type { Layer, Scene, SceneOp } from "@inspa/protocol";
import type { DrawTool } from "../view.js";

/** The drag type the Library puts on a component card (dropping one on a draft places it). */
export const COMPONENT_DRAG_TYPE = "application/x-inspa-component";

export type Tool = DrawTool;

/** Key → tool (E16 tools table); ⇧L is the arrow. */
export const TOOL_KEYS: Readonly<Record<string, Tool>> = { f: "frame", n: "note", r: "rect", o: "ellipse", l: "line", t: "text" };

export const TOOLS: ReadonlyArray<{ tool: Tool; label: string; key: string }> = [
  { tool: "frame", label: "Frame", key: "F" },
  { tool: "note", label: "Sticky note", key: "N" },
  { tool: "rect", label: "Rectangle", key: "R" },
  { tool: "ellipse", label: "Ellipse", key: "O" },
  { tool: "line", label: "Line", key: "L" },
  { tool: "arrow", label: "Arrow", key: "⇧L" },
  { tool: "pencil", label: "Pencil", key: "P" },
  { tool: "text", label: "Text", key: "T" },
];

/** What a prompt says of the drawn layers it is about (E16: "Make this" reads them). */
export function drawnContext(refs: readonly { name: string; kind: string; box: { x: number; y: number; w: number; h: number }; text?: string }[]): string {
  if (!refs.length) return "";
  const lines = refs.map((r) => `- ${r.name} (${r.kind}, ${r.box.w} × ${r.box.h} at ${r.box.x}, ${r.box.y})${r.text ? `: "${r.text}"` : ""}`);
  return `\n\nDrawn on the canvas, selected:\n${lines.join("\n")}`;
}

export interface Pt {
  x: number;
  y: number;
}
export interface Rect extends Pt {
  w: number;
  h: number;
}

/** A layer's top-left in the draft: its box plus every parent's. */
export function absOrigin(scene: Scene, id: string): Pt {
  let x = 0;
  let y = 0;
  for (let l: Layer | undefined = scene.layers[id]; l; l = l.parent ? scene.layers[l.parent] : undefined) {
    x += l.box.x;
    y += l.box.y;
  }
  return { x, y };
}

const contains = (r: Rect, p: Pt) => p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h;

/**
 * The topmost layer under `p` (the last child wins; a layer's children are checked before it). Hidden layers are skipped;
 * with `skipLocked`, so are locked ones and what they hold (a click on the canvas can't pick them; Layers still can).
 */
export function hitTest(scene: Scene, p: Pt, within: string | null = null, origin: Pt = { x: 0, y: 0 }, pad = 0, skipLocked = false): string | null {
  const kids = scene.children[within ?? ""] ?? [];
  for (let i = kids.length - 1; i >= 0; i--) {
    const l = scene.layers[kids[i]!];
    if (!l || l.hidden || (skipLocked && l.locked)) continue;
    const r = { x: origin.x + l.box.x, y: origin.y + l.box.y, w: l.box.w, h: l.box.h };
    if (l.kind === "frame") {
      const inner = hitTest(scene, p, l.id, r, pad, skipLocked);
      if (inner) return inner;
    }
    // A thin stroke is hard to hit: its box is padded.
    const g = pad && (l.kind === "pencil" || l.kind === "line" || l.kind === "arrow" || l.kind === "path") ? pad : 0;
    if (contains({ x: r.x - g, y: r.y - g, w: r.w + 2 * g, h: r.h + 2 * g }, p)) return l.id;
  }
  return null;
}

/** The frame a new layer starts in: the deepest frame under `p`, or null for the canvas. */
export function frameAt(scene: Scene, p: Pt): string | null {
  let at: string | null = null;
  let origin = { x: 0, y: 0 };
  for (;;) {
    const next: Layer | undefined = (scene.children[at ?? ""] ?? [])
      .slice()
      .reverse()
      .map((id) => scene.layers[id])
      .find((l) => l?.kind === "frame" && !l.hidden && contains({ x: origin.x + l.box.x, y: origin.y + l.box.y, w: l.box.w, h: l.box.h }, p));
    if (!next) return at;
    at = next.id;
    origin = { x: origin.x + next.box.x, y: origin.y + next.box.y };
  }
}

/**
 * The frame a drag of `ids` drops into with the pointer at `p` (WF-2): the deepest frame under it that is not one of the
 * dragged layers or inside one (a frame never goes into itself), or null for the canvas. A note always lands on the canvas.
 */
export function dropTarget(scene: Scene, ids: readonly string[], p: Pt): string | null {
  if (ids.some((id) => scene.layers[id]?.kind === "note")) return null;
  const moving = new Set(ids);
  const inMoving = (id: string) => {
    for (let l: Layer | undefined = scene.layers[id]; l; l = l.parent ? scene.layers[l.parent] : undefined) if (moving.has(l.id)) return true;
    return false;
  };
  let at: string | null = null;
  let origin = { x: 0, y: 0 };
  for (;;) {
    const next: Layer | undefined = (scene.children[at ?? ""] ?? [])
      .slice()
      .reverse()
      .map((id) => scene.layers[id])
      .find(
        (l) => l?.kind === "frame" && !l.hidden && !inMoving(l.id) && contains({ x: origin.x + l.box.x, y: origin.y + l.box.y, w: l.box.w, h: l.box.h }, p),
      );
    if (!next) return at;
    at = next.id;
    origin = { x: origin.x + next.box.x, y: origin.y + next.box.y };
  }
}

/**
 * The ops of moving the layers `ids` by `d` canvas px and dropping them into `target` (a frame id, or null for the canvas).
 * A layer whose parent changes is reparented through the scene's atomic `move` and keeps its place on the canvas (its box
 * is rebased on the new parent); the rest only move. Locked layers stay, and a layer whose parent is also dragged rides
 * along with it. Run them in one transaction: one undo step.
 */
export function moveOps(scene: Scene, ids: readonly string[], d: Pt, target: string | null | undefined): SceneOp[] {
  const picked = new Set(ids);
  const ops: SceneOp[] = [];
  const base = target ? absOrigin(scene, target) : { x: 0, y: 0 };
  for (const id of ids) {
    const l = scene.layers[id];
    if (!l || l.locked) continue;
    let up = l.parent ? scene.layers[l.parent] : undefined;
    while (up && !picked.has(up.id)) up = up.parent ? scene.layers[up.parent] : undefined;
    if (up) continue; // its parent moves it
    const abs = absOrigin(scene, id);
    const to = target === undefined ? (l.parent ?? null) : l.kind === "note" ? null : target; // undefined: each stays put
    if (to !== (l.parent ?? null)) {
      ops.push({ op: "move", id, parent: to });
      ops.push({ op: "update", id, patch: { box: { ...l.box, x: Math.round(abs.x + d.x - base.x), y: Math.round(abs.y + d.y - base.y) } } });
    } else ops.push({ op: "update", id, patch: { box: { ...l.box, x: Math.round(l.box.x + d.x), y: Math.round(l.box.y + d.y) } } });
  }
  return ops;
}

/** A resize handle: the four corners and the four sides (WF-2). */
export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export const HANDLES: readonly Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** Which way a handle moves each axis: -1 its low edge, 1 its high edge, 0 neither. */
export const handleAxes = (h: Handle): { x: -1 | 0 | 1; y: -1 | 0 | 1 } => ({
  x: h.includes("w") ? -1 : h.includes("e") ? 1 : 0,
  y: h.includes("n") ? -1 : h.includes("s") ? 1 : 0,
});

/**
 * The box `b` resized by dragging handle `h` by `d` (canvas px). ⇧ (`aspect`) keeps its proportions, ⌥ (`centre`) resizes
 * from the centre; otherwise the opposite edge stays put. Never smaller than 1 px.
 */
export function resizeBox(b: Rect, h: Handle, d: Pt, o: { aspect?: boolean; centre?: boolean } = {}): Rect {
  const { x: sx, y: sy } = handleAxes(h);
  const k = o.centre ? 2 : 1;
  let w = b.w + sx * d.x * k;
  let hh = b.h + sy * d.y * k;
  if (o.aspect && b.w > 0 && b.h > 0) {
    const s = sx && sy ? Math.max(w / b.w, hh / b.h) : sx ? w / b.w : hh / b.h;
    w = b.w * s;
    hh = b.h * s;
  }
  w = Math.max(1, Math.round(w));
  hh = Math.max(1, Math.round(hh));
  // The edge opposite the handle stays; the centre stays with ⌥, or on an axis the handle does not move but ⇧ resizes.
  const place = (lo: number, len: number, next: number, side: number) =>
    o.centre || side === 0 ? Math.round(lo + (len - next) / 2) : side < 0 ? lo + len - next : lo;
  return { x: place(b.x, b.w, w, sx), y: place(b.y, b.h, hh, sy), w, h: hh };
}

/** The ops of resizing the picked layers from their union box `from` to `to`: each scales with it, in one transaction. */
export function resizeOps(scene: Scene, ids: readonly string[], from: Rect, to: Rect): SceneOp[] {
  const fx = from.w ? to.w / from.w : 1;
  const fy = from.h ? to.h / from.h : 1;
  const picked = new Set(ids);
  const ops: SceneOp[] = [];
  for (const id of ids) {
    const l = scene.layers[id];
    if (!l || l.locked) continue;
    let up = l.parent ? scene.layers[l.parent] : undefined;
    while (up && !picked.has(up.id)) up = up.parent ? scene.layers[up.parent] : undefined;
    if (up) continue;
    const abs = absOrigin(scene, id);
    const po = l.parent ? absOrigin(scene, l.parent) : { x: 0, y: 0 };
    const x = Math.round(to.x + (abs.x - from.x) * fx - po.x);
    const y = Math.round(to.y + (abs.y - from.y) * fy - po.y);
    const box = { ...l.box, x, y, w: Math.max(l.box.w ? 1 : 0, Math.round(l.box.w * fx)), h: Math.max(l.box.h ? 1 : 0, Math.round(l.box.h * fy)) };
    ops.push({ op: "update", id, patch: { box } });
  }
  return ops;
}

/** The angle in degrees of `p` around `c` (0 to the right, clockwise on screen). */
export const angleAt = (c: Pt, p: Pt): number => (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI;

/** A rotation drag's angle: ⇧ snaps it to 15° steps. Kept in -180..180. */
export function rotateBy(a0: number, a1: number, snap: boolean): number {
  let d = a1 - a0;
  d = ((((d + 180) % 360) + 360) % 360) - 180;
  return snap ? Math.round(d / 15) * 15 : Math.round(d * 10) / 10;
}

/** The ops of rotating the picked layers by `deg` about `c` (canvas px): each turns, and its centre swings round `c`. */
export function rotateOps(scene: Scene, ids: readonly string[], c: Pt, deg: number): SceneOp[] {
  if (!deg) return [];
  const picked = new Set(ids);
  const rad = (deg * Math.PI) / 180;
  const ops: SceneOp[] = [];
  for (const id of ids) {
    const l = scene.layers[id];
    if (!l || l.locked) continue;
    let up = l.parent ? scene.layers[l.parent] : undefined;
    while (up && !picked.has(up.id)) up = up.parent ? scene.layers[up.parent] : undefined;
    if (up) continue;
    const abs = absOrigin(scene, id);
    const po = l.parent ? absOrigin(scene, l.parent) : { x: 0, y: 0 };
    const mx = abs.x + l.box.w / 2 - c.x;
    const my = abs.y + l.box.h / 2 - c.y;
    const nx = c.x + mx * Math.cos(rad) - my * Math.sin(rad);
    const ny = c.y + mx * Math.sin(rad) + my * Math.cos(rad);
    const r = (((((l.box.rotation ?? 0) + deg + 180) % 360) + 360) % 360) - 180;
    const box = { ...l.box, x: Math.round(nx - l.box.w / 2 - po.x), y: Math.round(ny - l.box.h / 2 - po.y), rotation: Math.round(r * 10) / 10 };
    ops.push({ op: "update", id, patch: { box } });
  }
  return ops;
}

/** The rectangle between two corners, whichever way the drag went. */
export const rectBetween = (a: Pt, b: Pt): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

/** A click without a drag draws this size (E16: any size, by drag). */
export const CLICK_SIZE: Readonly<Record<Tool, { w: number; h: number }>> = {
  frame: { w: 390, h: 300 },
  rect: { w: 120, h: 80 },
  ellipse: { w: 100, h: 100 },
  line: { w: 120, h: 0 },
  arrow: { w: 120, h: 0 },
  pencil: { w: 0, h: 0 },
  text: { w: 120, h: 24 },
  note: { w: 200, h: 150 },
};

const NAMES: Record<Tool, string> = {
  frame: "Frame",
  rect: "Rectangle",
  ellipse: "Ellipse",
  line: "Line",
  arrow: "Arrow",
  pencil: "Pencil",
  text: "Text",
  note: "Note",
};

let counter = 0;
/** A layer id no other layer (or person) has: time, a counter and a random tail. */
export const newLayerId = (): string => `l${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * The create op for a tool dragged from `a` to `b` (a click is `a === b`), in `parent`'s coordinates: `origin` is the
 * parent's top-left in the draft. Colours are the editor's tokens, which the host page carries, so a draft follows the
 * theme; the project's own tokens are picked in the inspector (DR-6).
 */
export function createFor(tool: Tool, a: Pt, b: Pt, parent: string | null, origin: Pt, id = newLayerId()): SceneOp {
  const drag = Math.abs(a.x - b.x) > 3 || Math.abs(a.y - b.y) > 3;
  const r = drag ? rectBetween(a, b) : { x: a.x, y: a.y, ...CLICK_SIZE[tool] };
  const box = { x: Math.round(r.x - origin.x), y: Math.round(r.y - origin.y), w: Math.round(r.w), h: Math.round(r.h) };
  const base = { id, name: NAMES[tool], parent, box };
  switch (tool) {
    case "frame":
      return {
        op: "create",
        layer: { ...base, kind: "frame", layout: { mode: "free" }, style: { fill: { token: "--paper" }, stroke: { token: "--line" }, strokeWidth: 1 } },
      };
    case "rect":
      return {
        op: "create",
        layer: { ...base, kind: "rect", style: { fill: { token: "--fill" }, stroke: { token: "--line-strong" }, strokeWidth: 1, radius: { value: "4" } } },
      };
    case "ellipse":
      return { op: "create", layer: { ...base, kind: "ellipse", style: { fill: { token: "--fill" }, stroke: { token: "--line-strong" }, strokeWidth: 1 } } };
    case "line":
    case "arrow": {
      // The line runs corner to corner of its box in the direction it was dragged.
      const down = (b.y - a.y) * (b.x - a.x) >= 0;
      const w = Math.max(box.w, 1);
      const h = Math.max(box.h, 1);
      const points: [[number, number], [number, number]] = drag
        ? down
          ? [
              [0, 0],
              [w, h],
            ]
          : [
              [0, h],
              [w, 0],
            ]
        : [
            [0, 0],
            [w, 0],
          ];
      return {
        op: "create",
        layer: { ...base, kind: tool, box: { ...box, w, h: drag ? h : 1 }, points, style: { stroke: { token: "--sel" }, strokeWidth: 1.5 } },
      };
    }
    case "pencil":
      // A click without a drag draws nothing: a stroke needs a path (see `pencilOp`).
      return { op: "create", layer: { ...base, kind: "rect", box: { ...box, w: 0, h: 0 } } };
    case "text":
      return { op: "create", layer: { ...base, kind: "text", text: "Text", color: { token: "--ink" } } };
    case "note":
      return { op: "create", layer: { ...base, kind: "note", text: "", color: "yellow", at: new Date().toISOString() } };
  }
}

/** Corner-cutting smoothing (Chaikin, one pass) of a freehand path: the stroke keeps its ends and loses the hand's jitter. */
export function smoothPath(pts: readonly Pt[]): Pt[] {
  if (pts.length < 3) return [...pts];
  const out: Pt[] = [pts[0]!];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    out.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 }, { x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
  }
  out.push(pts[pts.length - 1]!);
  return out;
}

/**
 * The create op for a freehand stroke (E16 Pencil, ⇧P): the smoothed path in a box that just holds it, the points in the
 * box's own coordinates. In `parent`'s coordinates like any layer; a stroke of one point is nothing and gives null.
 */
export function pencilOp(path: readonly Pt[], parent: string | null, origin: Pt, id = newLayerId()): SceneOp | null {
  if (path.length < 2) return null;
  const pts = smoothPath(path);
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  const w = Math.max(Math.max(...xs) - x0, 1);
  const h = Math.max(Math.max(...ys) - y0, 1);
  return {
    op: "create",
    layer: {
      id,
      name: "Pencil",
      parent,
      kind: "pencil",
      box: { x: Math.round(x0 - origin.x), y: Math.round(y0 - origin.y), w: Math.round(w), h: Math.round(h) },
      points: pts.map((p) => [Math.round((p.x - x0) * 10) / 10, Math.round((p.y - y0) * 10) / 10] as [number, number]),
      style: { stroke: { token: "--sel" }, strokeWidth: 2 },
    },
  };
}

/**
 * The layer a click picks: inside `scope` (null is the canvas) the top layer under the pointer, so clicking a child of a
 * frame picks the frame until the frame is entered. `deep` (⌘-click) picks the layer actually under the pointer.
 */
export function pickInScope(scene: Scene, hit: string, scope: string | null, deep: boolean): string {
  if (deep) return hit;
  for (let id = hit; ; ) {
    const l = scene.layers[id];
    if (!l) return hit;
    if ((l.parent ?? null) === scope || !l.parent) return id;
    id = l.parent;
  }
}

/** The top-level layers a marquee (canvas px) touches: the ones a person picks with a marquee, frames and shapes alike. */
export function layersIn(scene: Scene, x0: number, y0: number, x1: number, y1: number): string[] {
  const [l, r, t, b] = [Math.min(x0, x1), Math.max(x0, x1), Math.min(y0, y1), Math.max(y0, y1)];
  return (scene.children[""] ?? []).filter((id) => {
    const k = scene.layers[id];
    return !!k && !k.hidden && !k.locked && k.box.x < r && k.box.x + k.box.w > l && k.box.y < b && k.box.y + k.box.h > t;
  });
}
