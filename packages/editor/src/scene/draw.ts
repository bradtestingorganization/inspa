/**
 * Drawing on a draft (E16 › DR-2): the tools, and the pure parts of using them: where a point lands in the scene, which
 * layer it hits, and the scene op a drag becomes. Positions are in the draft's own px (the frame's top-left is 0, 0).
 */
import type { Layer, Scene, SceneOp } from "@inspa/protocol";
import type { DrawTool } from "../view.js";

/** The drag type the Library puts on a component card (dropping one on a draft places it). */
export const COMPONENT_DRAG_TYPE = "application/x-inspa-component";

export type Tool = DrawTool;

/** Key → tool. */
export const TOOL_KEYS: Readonly<Record<string, Tool>> = {
  f: "frame",
  n: "note",
  r: "rect",
  o: "ellipse",
  l: "arrow",
  "⇧l": "line",
  p: "pencil",
  "⇧p": "highlighter",
  "⇧e": "eraser",
  t: "text",
};

/** The strip, in order. A component comes from the library, so it is not a tool. */
export const TOOLS: ReadonlyArray<{ tool: Tool; label: string; key: string }> = [
  { tool: "frame", label: "New screen", key: "F" },
  { tool: "rect", label: "Rectangle", key: "R" },
  { tool: "ellipse", label: "Circle", key: "O" },
  { tool: "arrow", label: "Arrow", key: "L" },
  { tool: "line", label: "Line", key: "⇧L" },
  { tool: "pencil", label: "Pencil", key: "P" },
  { tool: "highlighter", label: "Highlighter", key: "⇧P" },
  { tool: "eraser", label: "Eraser", key: "⇧E" },
  { tool: "text", label: "Text", key: "T" },
  { tool: "note", label: "Note", key: "N" },
];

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

export const centreOf = (r: Rect): Pt => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** `p` turned by `deg` about `c`. */
export function turn(p: Pt, c: Pt, deg: number): Pt {
  if (!deg) return p;
  const t = (deg * Math.PI) / 180;
  const [x, y] = [p.x - c.x, p.y - c.y];
  return { x: c.x + x * Math.cos(t) - y * Math.sin(t), y: c.y + x * Math.sin(t) + y * Math.cos(t) };
}

/** The name a group's frame gets; ungroup only takes groups apart, never a drawn frame. */
export const GROUP_NAME = "Group";

/** An outline with nothing in it: what is behind it shows, and can be picked through it. */
export const isHollow = (l: Layer): boolean => (l.kind === "rect" || l.kind === "ellipse") && !!l.style?.stroke && !l.style.fill;

function nearLine(pts: readonly (readonly [number, number])[], p: Pt, by: number): boolean {
  return pts.some(([x, y], i) => {
    const [x2, y2] = pts[i + 1] ?? pts[i]!;
    const [dx, dy] = [x2 - x, y2 - y];
    const len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((p.x - x) * dx + (p.y - y) * dy) / len)) : 0;
    return Math.hypot(p.x - x - t * dx, p.y - y - t * dy) <= by;
  });
}

/** Whether `p` is on `l`, whose box is `r` on the canvas. A line only counts near itself; an outline too, with `through`. */
function onLayer(l: Layer, r: Rect, p0: Pt, pad: number, through: boolean): boolean {
  const p = turn(p0, centreOf(r), -(l.box.rotation ?? 0));
  if (l.kind === "frame" && l.name === GROUP_NAME && !l.style) return false;
  if ("points" in l) return nearLine(l.points, { x: p.x - r.x, y: p.y - r.y }, pad + (l.style?.strokeWidth ?? 1.5) / 2);
  const g = l.kind === "path" ? pad : 0;
  if (!through || !isHollow(l)) return contains({ x: r.x - g, y: r.y - g, w: r.w + 2 * g, h: r.h + 2 * g }, p);
  const by = pad + (l.style?.strokeWidth ?? 1) / 2;
  if (l.kind === "rect") {
    const inner = { x: r.x + by, y: r.y + by, w: r.w - 2 * by, h: r.h - 2 * by };
    return contains({ x: r.x - by, y: r.y - by, w: r.w + 2 * by, h: r.h + 2 * by }, p) && !(inner.w > 0 && inner.h > 0 && contains(inner, p));
  }
  const c = centreOf(r);
  const out = (k: number) => {
    const [rx, ry] = [r.w / 2 + k, r.h / 2 + k];
    return rx <= 0 || ry <= 0 || Math.hypot((p.x - c.x) / rx, (p.y - c.y) / ry) > 1;
  };
  return !out(by) && out(-by);
}

const contains = (r: Rect, p: Pt) => p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h;

/**
 * The topmost layer under `p` (the last child wins; a layer's children are checked before it). Hidden layers are skipped;
 * with `skipLocked`, so are locked ones and what they hold (a click on the canvas can't pick them; Layers still can).
 * `pad` widens lines and outlines. `through` picks what is behind an outline; `skip` says which layers to look past.
 */
export function hitTest(
  scene: Scene,
  p: Pt,
  within: string | null = null,
  origin: Pt = { x: 0, y: 0 },
  pad = 0,
  skipLocked = false,
  through = false,
  skip?: (id: string) => boolean,
): string | null {
  const kids = scene.children[within ?? ""] ?? [];
  for (let i = kids.length - 1; i >= 0; i--) {
    const l = scene.layers[kids[i]!];
    if (!l || l.hidden || skip?.(l.id) || (skipLocked && l.locked)) continue;
    const r = { x: origin.x + l.box.x, y: origin.y + l.box.y, w: l.box.w, h: l.box.h };
    if (l.kind === "frame") {
      const inner = hitTest(scene, turn(p, centreOf(r), -(l.box.rotation ?? 0)), l.id, r, pad, skipLocked, through, skip);
      if (inner) return inner;
    }
    if (onLayer(l, r, p, pad, through)) return l.id;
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

/** A resize keeps the proportions with ⇧ (`aspect`) and the centre with ⌥ (`centre`). */
export interface ResizeKeys {
  aspect?: boolean;
  centre?: boolean;
}

/** Which axes a resize turns over: the handle was dragged past the edge across from it. */
export function flipsOf(b: Rect, h: Handle, d: Pt, o: ResizeKeys = {}): { x: boolean; y: boolean } {
  const { x: sx, y: sy } = handleAxes(h);
  const k = o.centre ? 2 : 1;
  return { x: !!sx && b.w + sx * d.x * k < 0, y: !!sy && b.h + sy * d.y * k < 0 };
}

/**
 * The box `b` resized by dragging handle `h` by `d` (canvas px). ⇧ (`aspect`) keeps its proportions, ⌥ (`centre`) resizes
 * from the centre; otherwise the opposite edge stays put, and a drag past it goes on on the other side. Never smaller than
 * 1 px.
 */
export function resizeBox(b: Rect, h: Handle, d: Pt, o: ResizeKeys = {}): Rect {
  const { x: sx, y: sy } = handleAxes(h);
  const flip = flipsOf(b, h, d, o);
  const k = o.centre ? 2 : 1;
  let w = Math.abs(b.w + sx * d.x * k);
  let hh = Math.abs(b.h + sy * d.y * k);
  if (o.aspect && b.w > 0 && b.h > 0) {
    const s = sx && sy ? Math.max(w / b.w, hh / b.h) : sx ? w / b.w : hh / b.h;
    w = b.w * s;
    hh = b.h * s;
  }
  w = Math.max(1, Math.round(w));
  hh = Math.max(1, Math.round(hh));
  // The edge opposite the handle stays; the centre stays with ⌥, or on an axis the handle does not move but ⇧ resizes.
  const place = (lo: number, len: number, next: number, side: number, over: boolean) => {
    if (o.centre || side === 0) return Math.round(lo + (len - next) / 2);
    const still = side < 0 ? lo + len : lo;
    return side < 0 === over ? still : still - next;
  };
  return { x: place(b.x, b.w, w, sx, flip.x), y: place(b.y, b.h, hh, sy, flip.y), w, h: hh };
}

/** `b` turned by `deg` with a new box `to` in its own axes: the place that keeps the edges the resize left alone where they were. */
export function resizeTurned(b: Rect, to: Rect, deg: number): Rect {
  const c = centreOf(b);
  const m = turn(centreOf(to), c, deg);
  return { ...to, x: Math.round(m.x - to.w / 2), y: Math.round(m.y - to.h / 2) };
}

const sizeOf = (l: Extract<Layer, { kind: "text" }>): number => {
  const v = l.typeStyle && "value" in l.typeStyle ? Number.parseFloat(l.typeStyle.value) : Number.NaN;
  return v > 0 ? v : TEXT_SIZE;
};

/**
 * The ops of resizing the picked layers from their union box `from` to `to`: each scales with it, in one transaction. A
 * line's points and what is in a group scale too, a drawn frame's insides stay; `letters` scales text, not only its box.
 */
export function resizeOps(scene: Scene, ids: readonly string[], from: Rect, to: Rect, flip = { x: false, y: false }, letters = false): SceneOp[] {
  const fx = from.w ? to.w / from.w : 1;
  const fy = from.h ? to.h / from.h : 1;
  const picked = new Set(ids);
  const ops: SceneOp[] = [];
  const scale = (l: Layer, x: number, y: number) => {
    const box = {
      ...l.box,
      x: Math.round(x),
      y: Math.round(y),
      w: Math.max(l.box.w ? 1 : 0, Math.round(l.box.w * fx)),
      h: Math.max(l.box.h ? 1 : 0, Math.round(l.box.h * fy)),
    };
    const patch: Record<string, unknown> = { box };
    if ("points" in l) {
      const dot = (v: number, f: number, len: number, over: boolean) => Math.round((over ? len - v : v) * f * 10) / 10;
      patch.points = l.points.map(([px, py]) => [dot(px, fx, l.box.w, flip.x), dot(py, fy, l.box.h, flip.y)]);
    } else if (l.kind === "text") {
      if (letters) patch.typeStyle = { value: `${Math.max(4, Math.round(sizeOf(l) * fy * 10) / 10)}px` };
      else if (fx !== 1) patch.sizing = { w: "fixed", h: "hug" };
    }
    ops.push({ op: "update", id: l.id, patch });
    if (l.kind !== "frame" || l.name !== GROUP_NAME) return;
    for (const kid of scene.children[l.id] ?? []) {
      const k = scene.layers[kid];
      if (k) scale(k, (flip.x ? l.box.w - k.box.x - k.box.w : k.box.x) * fx, (flip.y ? l.box.h - k.box.y - k.box.h : k.box.y) * fy);
    }
  };
  for (const id of ids) {
    const l = scene.layers[id];
    if (!l || l.locked) continue;
    let up = l.parent ? scene.layers[l.parent] : undefined;
    while (up && !picked.has(up.id)) up = up.parent ? scene.layers[up.parent] : undefined;
    if (up) continue;
    const abs = absOrigin(scene, id);
    const po = l.parent ? absOrigin(scene, l.parent) : { x: 0, y: 0 };
    const at = (v: number, len: number, lo: number, size: number, f: number, start: number, over: boolean) => start + (over ? lo + size - v - len : v - lo) * f;
    scale(l, at(abs.x, l.box.w, from.x, from.w, fx, to.x, flip.x) - po.x, at(abs.y, l.box.h, from.y, from.h, fy, to.y, flip.y) - po.y);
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

/** The size of drawn text, in canvas px, until another is picked. */
export const TEXT_SIZE = 14;

/** A click without a drag draws this size (E16: any size, by drag). */
export const CLICK_SIZE: Readonly<Record<Tool, { w: number; h: number }>> = {
  frame: { w: 390, h: 300 },
  rect: { w: 120, h: 80 },
  ellipse: { w: 100, h: 100 },
  arrow: { w: 120, h: 0 },
  line: { w: 120, h: 0 },
  pencil: { w: 0, h: 0 },
  highlighter: { w: 0, h: 0 },
  eraser: { w: 0, h: 0 },
  text: { w: 120, h: 24 },
  note: { w: 190, h: 128 },
};

const NAMES: Record<Tool, string> = {
  frame: "Frame",
  rect: "Rectangle",
  ellipse: "Ellipse",
  arrow: "Arrow",
  line: "Line",
  pencil: "Pencil",
  highlighter: "Highlighter",
  eraser: "Eraser",
  text: "Text",
  note: "Note",
};

let counter = 0;
/** A layer id no other layer (or person) has: time, a counter and a random tail. */
export const newLayerId = (): string => `l${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * The create op for a tool dragged from `a` to `b` (a click is `a === b`), in `parent`'s coordinates: `origin` is the
 * parent's top-left in the draft. A shape is an outline in `ink`, so what it goes around still shows; the project's own
 * tokens are picked in the right panel.
 */
// allow-raw-hex: the default ink on a drawing, data and not chrome
export function createFor(tool: Tool, a: Pt, b: Pt, parent: string | null, origin: Pt, id = newLayerId(), ink = "#3a3932"): SceneOp {
  const drag = Math.abs(a.x - b.x) > 3 || Math.abs(a.y - b.y) > 3;
  const r = drag ? rectBetween(a, b) : { x: a.x, y: a.y, ...CLICK_SIZE[tool] };
  const box = { x: Math.round(r.x - origin.x), y: Math.round(r.y - origin.y), w: Math.round(r.w), h: Math.round(r.h) };
  const base = { id, name: NAMES[tool], parent, box };
  const stroke = { value: ink };
  switch (tool) {
    case "frame":
      return {
        op: "create",
        layer: { ...base, kind: "frame", layout: { mode: "free" }, style: { fill: { token: "--paper" }, stroke: { token: "--line" }, strokeWidth: 1 } },
      };
    case "rect":
      return {
        op: "create",
        layer: { ...base, kind: "rect", style: { stroke, strokeWidth: 1.5, radius: { value: "6" } } },
      };
    case "ellipse":
      return { op: "create", layer: { ...base, kind: "ellipse", style: { stroke, strokeWidth: 2.5 } } };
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
        layer: { ...base, kind: tool, box: { ...box, w, h: drag ? h : 1 }, points, style: { stroke, strokeWidth: 2.5 } },
      };
    }
    case "pencil":
    case "highlighter":
    case "eraser":
      // A click without a drag draws nothing: a stroke needs a path (see `pencilOp`).
      return { op: "create", layer: { ...base, kind: "rect", box: { ...box, w: 0, h: 0 } } };
    case "text":
      return { op: "create", layer: { ...base, kind: "text", text: "Text", color: stroke, sizing: { w: drag ? "fixed" : "hug", h: "hug" } } };
    case "note":
      return { op: "create", layer: { ...base, kind: "note", text: "", color: "yellow", at: new Date().toISOString() } };
  }
}

/**
 * The create op for a freehand stroke: the path in a box that just holds it, the points in the box's own coordinates. In
 * `parent`'s coordinates like any layer; no points at all is nothing and gives null, one is a dot.
 */
// allow-raw-hex: the default ink on a drawing, data and not chrome
export function pencilOp(path: readonly Pt[], parent: string | null, origin: Pt, id = newLayerId(), ink = "#3a3932"): SceneOp | null {
  if (!path.length) return null;
  const xs = path.map((p) => p.x);
  const ys = path.map((p) => p.y);
  const x0 = Math.round(Math.min(...xs) - origin.x);
  const y0 = Math.round(Math.min(...ys) - origin.y);
  const long = (lo: number, at: readonly number[], o: number) => Math.max(1, Math.round(Math.max(...at) - o) - lo);
  return {
    op: "create",
    layer: {
      id,
      name: "Pencil",
      parent,
      kind: "pencil",
      box: { x: x0, y: y0, w: long(x0, xs, origin.x), h: long(y0, ys, origin.y) },
      points: path.map((p) => [Math.round((p.x - origin.x - x0) * 10) / 10, Math.round((p.y - origin.y - y0) * 10) / 10] as [number, number]),
      style: { stroke: { value: ink }, strokeWidth: 2.5 },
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

/** The top-level layers a marquee (canvas px) touches: a line only where it runs, everything else by its box. */
export function layersIn(scene: Scene, x0: number, y0: number, x1: number, y1: number): string[] {
  const [l, r, t, b] = [Math.min(x0, x1), Math.max(x0, x1), Math.min(y0, y1), Math.max(y0, y1)];
  return (scene.children[""] ?? []).filter((id) => {
    const k = scene.layers[id];
    if (!k || k.hidden || k.locked || k.box.x >= r || k.box.x + k.box.w <= l || k.box.y >= b || k.box.y + k.box.h <= t) return false;
    if (!("points" in k) || k.box.rotation) return true;
    const pts = k.points.map(([x, y]) => ({ x: x + k.box.x, y: y + k.box.y }));
    return pts.some((p, i) => crosses(p, pts[i + 1] ?? p, l, t, r, b));
  });
}

/** Whether the line from `p` to `q` touches the box: what is left of it after each side cuts it. */
function crosses(p: Pt, q: Pt, l: number, t: number, r: number, b: number): boolean {
  let [lo, hi] = [0, 1];
  for (const [d, room] of [
    [p.x - q.x, p.x - l],
    [q.x - p.x, r - p.x],
    [p.y - q.y, p.y - t],
    [q.y - p.y, b - p.y],
  ] as const) {
    if (!d && room < 0) return false;
    if (d < 0) lo = Math.max(lo, room / d);
    else if (d > 0) hi = Math.min(hi, room / d);
  }
  return lo <= hi;
}
