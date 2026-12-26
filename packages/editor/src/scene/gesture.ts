/**
 * A drag on the canvas, from its press to its release: what it would do to the drawing with the pointer where it is now.
 * The canvas shows that on every frame and does the same on release, so nothing changes when the button comes up.
 */
import type { Layer, Scene, SceneOp } from "@inspa/protocol";
import { applySceneOps } from "@inspa/protocol";
import { snapBox, type Guide, type SnapBoxOptions, type SnapEdge } from "../frames/guides-geometry.js";
import { duplicateOps } from "./arrange.js";
import {
  absOrigin,
  angleAt,
  CLICK_SIZE,
  createFor,
  dropTarget,
  flipsOf,
  frameAt,
  GROUP_NAME,
  handleAxes,
  hitTest,
  moveOps,
  newLayerId,
  pencilOp,
  rectBetween,
  resizeBox,
  resizeOps,
  resizeTurned,
  rotateBy,
  rotateOps,
  turn,
  type Handle,
  type Pt,
  type Rect,
  type Tool,
} from "./draw.js";
import { lineEnds, linePatch, snapAngle, steady, stickTo, withArrows } from "./stroke.js";

/** The keys held now: they can go down and come up in the middle of a drag. */
export interface Held {
  shift: boolean;
  alt: boolean;
  /** ⌘ or Ctrl: nothing snaps, no arrow sticks. */
  cmd: boolean;
}

/** How the next drawing looks. */
export interface Look {
  ink: string;
  width: number;
  filled: boolean;
  textSize: number;
  noteColor: string;
  noteSize: number;
}

type Snaps = { others: readonly Rect[]; parent?: Rect };
export type Gesture =
  | { kind: "draw"; tool: Tool; id: string; a: Pt; path: Pt[]; snaps: Snaps }
  | { kind: "move"; ids: string[]; a: Pt; base: Rect; from: string | null; copies: string[]; snaps: Snaps }
  | { kind: "resize"; ids: string[]; a: Pt; handle: Handle; base: Rect; turned: number; snaps: Snaps }
  | { kind: "rotate"; ids: string[]; c: Pt; a0: number; base: Rect }
  | { kind: "end"; id: string; end: 0 | 1 }
  /** `on`: the drawn screens the press is in; a drag that starts there rubs out what is on them, not them. `tap`: what a plain click takes. */
  | { kind: "erase"; ids: Set<string>; on: ReadonlySet<string>; tap: string | null };

export interface Step {
  /** What the release does; also what shows until then, unless `shows` says otherwise. */
  ops: SceneOp[];
  shows?: SceneOp[];
  /** The layers it made. */
  made?: string[];
  guides: readonly Guide[];
  /** The box to say a size beside, and what it says. */
  says?: { box: Rect; text: string };
  /** The drawn frame the drop goes into, and the layers an arrow's ends stick to. */
  into?: string;
  sticks: string[];
}

const NOTHING: Step = { ops: [], guides: [], sticks: [] };
const SHAPES: ReadonlySet<Tool> = new Set<Tool>(["frame", "rect", "ellipse", "note", "text"]);

/** A press that moves less than this, in screen px, is a click. */
export const SLOP = 4;

export const isStroke = (t: Tool): boolean => t === "pencil" || t === "highlighter";

/** Drawn from far away, a line or a word is as big on screen as it is up close. */
export const farScale = (zoom: number): number => Math.max(1, 1 / zoom);

/** The smallest box around the layers `ids` on the canvas. */
export function unionBox(scene: Scene, ids: readonly string[]): Rect {
  const boxes = ids.flatMap((id) => (scene.layers[id] ? [{ ...absOrigin(scene, id), w: scene.layers[id]!.box.w, h: scene.layers[id]!.box.h }] : []));
  if (!boxes.length) return { x: 0, y: 0, w: 0, h: 0 };
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}

/** The ops of drawing a layer: the layer, and for a frame drawn on the canvas the top-level layers it covers move into it. */
export function drawOps(scene: Scene, tool: Tool, a: Pt, b: Pt, id?: string, path?: readonly Pt[], ink?: string): SceneOp[] {
  // A note is always top level, a note on the canvas, never part of a frame. A line is in the frame that holds both its ends,
  // everything else in the frame it starts in.
  const start = tool === "note" ? null : frameAt(scene, a);
  const parent = (tool === "arrow" || tool === "line") && start !== frameAt(scene, b) ? null : start;
  const origin = parent ? absOrigin(scene, parent) : { x: 0, y: 0 };
  if (tool === "eraser") return [];
  if (isStroke(tool)) {
    const op = pencilOp(path ?? [a, b], parent, origin, id, ink);
    return op ? [op] : [];
  }
  const create = createFor(tool, a, b, parent, origin, id, ink);
  if (create.op !== "create") return [];
  const ops: SceneOp[] = [create];
  const f = create.layer;
  if (f.kind === "frame" && parent === null) {
    // A frame wraps what was drawn under it: every top-level layer wholly inside moves in, keeping its place on the canvas.
    for (const kid of scene.children[""] ?? []) {
      const l = scene.layers[kid];
      if (!l || l.hidden || l.kind === "note") continue; // a frame never takes a note in
      const inside = l.box.x >= f.box.x && l.box.y >= f.box.y && l.box.x + l.box.w <= f.box.x + f.box.w && l.box.y + l.box.h <= f.box.y + f.box.h;
      if (!inside) continue;
      ops.push({ op: "move", id: kid, parent: f.id });
      ops.push({ op: "update", id: kid, patch: { box: { ...l.box, x: l.box.x - f.box.x, y: l.box.y - f.box.y } } });
    }
  }
  return ops;
}

/** The colour a tool draws in: black is no use for highlighting, so that is yellow then. */
// allow-raw-hex: an ink
export const inkFor = (tool: Tool | null, ink: string): string => (tool === "highlighter" && ink === "#3a3932" ? "#eab308" : ink);

/** The see-through colour a filled shape has inside. */
export const tint = (hex: string): string => (/^#[0-9a-f]{6}$/i.test(hex) ? `${hex}2e` : hex);

/** A line's thickness on the canvas: a shape's outline is finer than a line, a highlighter far wider. */
export const strokeOf = (kind: string, width: number, zoom: number): number =>
  width * farScale(zoom) * (kind === "rect" ? 0.6 : kind === "highlighter" ? 7 : 1);

/** Gives a new layer the look picked in the strip. */
function dressed(op: SceneOp, tool: Tool, look: Look, zoom: number): SceneOp {
  if (op.op !== "create") return op;
  const l = op.layer;
  const far = farScale(zoom);
  if (l.kind === "frame") return op;
  if (l.kind === "note") return { ...op, layer: { ...l, color: look.noteColor as typeof l.color, scale: far * look.noteSize } };
  if (l.kind === "text") {
    const size = Math.round(look.textSize * (l.parent ? 1 : far) * 10) / 10;
    return { ...op, layer: { ...l, typeStyle: { value: `${size}px` } } };
  }
  const style = { ...l.style, strokeWidth: strokeOf(tool, look.width, zoom) };
  if (tool === "highlighter") return { ...op, layer: { ...l, name: "Highlighter", style: { ...style, opacity: 0.35 } } };
  if (look.filled && (l.kind === "rect" || l.kind === "ellipse")) return { ...op, layer: { ...l, style: { ...style, fill: { value: tint(look.ink) } } } };
  return { ...op, layer: { ...l, style } };
}

const sizeText = (b: Rect) => `${Math.round(b.w)} × ${Math.round(b.h)}`;
const edge = (v: number): SnapEdge => (v < 0 ? "lo" : v > 0 ? "hi" : "fixed");

/** Whether the pointer has gone far enough from its press for a drag. */
export const isDrag = (a: Pt, p: Pt, zoom: number): boolean => Math.hypot(p.x - a.x, p.y - a.y) * zoom >= SLOP;

function drawStep(scene: Scene, g: Extract<Gesture, { kind: "draw" }>, p: Pt, held: Held, zoom: number, look: Look): Step {
  const { tool, id } = g;
  const dress = (ops: SceneOp[]) => ops.map((op, i) => (i ? op : dressed(op, tool, look, zoom)));
  if (isStroke(tool)) return { ...NOTHING, ops: dress(drawOps(scene, tool, g.a, p, id, steady(g.path), inkFor(tool, look.ink))), made: [id] };
  let a = g.a;
  let b = p;
  if (!SHAPES.has(tool)) {
    if (held.shift) b = snapAngle(a, b);
    const from = held.cmd ? null : stickTo(scene, a, b, zoom);
    const to = held.cmd ? null : stickTo(scene, b, a, zoom);
    const [first] = dress(drawOps(scene, tool, a, b, id, undefined, look.ink));
    if (first?.op !== "create") return NOTHING;
    // `createFor` calls 3 px or less a click: from up close that is a short line all the same.
    const at = linePatch(a, b, first.layer.parent ? absOrigin(scene, first.layer.parent) : { x: 0, y: 0 });
    const layer = { ...first.layer, ...at, ...(from ? { from } : {}), ...(to ? { to } : {}) } as Layer;
    return { ...NOTHING, ops: withArrows(scene, [{ op: "create", layer }]), made: [id], sticks: [from, to].filter((x) => x !== null) };
  }
  let guides: readonly Guide[] = [];
  if (held.shift) {
    const by = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    b = { x: a.x + (b.x < a.x ? -by : by), y: a.y + (b.y < a.y ? -by : by) };
  }
  if (held.alt) a = { x: 2 * a.x - b.x, y: 2 * a.y - b.y };
  if (!held.shift && !held.alt && !held.cmd) {
    const s = snapBox(rectBetween(a, b), g.snaps.others, { zoom, edges: { x: edge(b.x - a.x), y: edge(b.y - a.y) }, ...parentOf(g.snaps) });
    b = { x: b.x < a.x ? s.box.x : s.box.x + s.box.w, y: b.y < a.y ? s.box.y : s.box.y + s.box.h };
    a = { x: b.x < a.x ? s.box.x + s.box.w : s.box.x, y: b.y < a.y ? s.box.y + s.box.h : s.box.y };
    guides = s.guides;
  }
  const box = rectBetween(a, b);
  return { ...NOTHING, ops: dress(drawOps(scene, tool, a, b, id, undefined, look.ink)), made: [id], guides, says: { box, text: sizeText(box) } };
}

const parentOf = (s: Snaps): Pick<SnapBoxOptions, "parent"> => (s.parent ? { parent: s.parent } : {});

/** What a click with `tool` makes at `a`: its usual size, as big on screen from far away. A click with a line tool or a pen is nothing. */
export function clickOps(scene: Scene, tool: Tool, a: Pt, id: string, zoom: number, look: Look): SceneOp[] {
  if (tool === "arrow" || tool === "line" || tool === "eraser" || isStroke(tool)) return [];
  const ops = drawOps(scene, tool, a, a, id, undefined, inkFor(tool, look.ink)).map((op, i) => (i ? op : dressed(op, tool, look, zoom)));
  const [first] = ops;
  if (first?.op !== "create" || tool === "frame" || first.layer.parent) return ops;
  const { w, h } = CLICK_SIZE[tool];
  const k = farScale(zoom) * (tool === "note" ? look.noteSize : 1);
  return [{ ...first, layer: { ...first.layer, box: { ...first.layer.box, w: Math.round(w * k), h: Math.round(h * k) } } }];
}

function moveStep(scene: Scene, g: Extract<Gesture, { kind: "move" }>, p: Pt, held: Held, zoom: number): Step {
  const raw = { x: p.x - g.a.x, y: p.y - g.a.y };
  // ⇧ keeps the move on the axis it went further on.
  const across = Math.abs(raw.x) >= Math.abs(raw.y);
  if (held.shift) raw[across ? "y" : "x"] = 0;
  const s = snapBox({ ...g.base, x: g.base.x + raw.x, y: g.base.y + raw.y }, g.snaps.others, {
    zoom,
    off: held.cmd,
    ...(held.shift ? { edges: across ? { y: "fixed" } : { x: "fixed" } } : {}),
    ...parentOf(g.snaps),
  });
  const d = { x: s.box.x - g.base.x, y: s.box.y - g.base.y };
  const into = dropTarget(scene, g.ids, p);
  const drop = into && into !== g.from ? { into } : {};
  if (!held.alt) return { ...NOTHING, ops: withArrows(scene, moveOps(scene, g.ids, d, into)), guides: s.guides, ...drop };
  // ⌥ leaves the originals where they are and moves copies, always the same ones.
  let i = 0;
  const { ops, ids } = duplicateOps(scene, g.ids, { x: 0, y: 0 }, () => (g.copies[i++] ??= newLayerId()));
  if (!ops.length) return NOTHING;
  const moved = moveOps(applySceneOps(scene, ops), ids, d, into);
  return { ...NOTHING, ops: withArrows(scene, [...ops, ...moved]), made: ids, guides: s.guides, ...drop };
}

function resizeStep(scene: Scene, g: Extract<Gesture, { kind: "resize" }>, p: Pt, held: Held, zoom: number): Step {
  const { base, handle, turned } = g;
  const ax = handleAxes(handle);
  const only = g.ids.length === 1 ? scene.layers[g.ids[0]!] : undefined;
  const corner = ax.x !== 0 && ax.y !== 0;
  // Words keep their shape from a corner; from a side their box gets wider and they wrap.
  const letters = corner && g.ids.some((id) => scene.layers[id]?.kind === "text" || scene.layers[id]?.name === GROUP_NAME);
  const keys = { aspect: held.shift || (corner && only?.kind === "text"), centre: held.alt };
  const d = turn({ x: p.x - g.a.x, y: p.y - g.a.y }, { x: 0, y: 0 }, -turned);
  const flip = flipsOf(base, handle, d, keys);
  let to = resizeBox(base, handle, d, keys);
  let guides: readonly Guide[] = [];
  if (turned) to = resizeTurned(base, to, turned);
  else if (!keys.aspect && !keys.centre && !held.cmd) {
    const s = snapBox(to, g.snaps.others, { zoom, edges: { x: edge(flip.x ? -ax.x : ax.x), y: edge(flip.y ? -ax.y : ax.y) }, ...parentOf(g.snaps) });
    to = { ...s.box, w: Math.max(1, s.box.w), h: Math.max(1, s.box.h) };
    guides = s.guides;
  }
  return { ...NOTHING, ops: withArrows(scene, resizeOps(scene, g.ids, base, to, flip, letters)), guides, says: { box: to, text: sizeText(to) } };
}

function endStep(scene: Scene, g: Extract<Gesture, { kind: "end" }>, p: Pt, held: Held, zoom: number): Step {
  const l = scene.layers[g.id];
  if (l?.kind !== "arrow" && l?.kind !== "line") return NOTHING;
  const ends = lineEnds(scene, l);
  const still = ends[g.end ? 0 : 1];
  const at = held.shift ? snapAngle(still, p) : p;
  const on = held.cmd ? null : stickTo(scene, at, still, zoom, l.id);
  const key = g.end ? "to" : "from";
  ends[g.end] = at;
  // A turned line is written straight again: its ends say where it runs.
  const { box, points } = linePatch(ends[0], ends[1], l.parent ? absOrigin(scene, l.parent) : { x: 0, y: 0 });
  const op: SceneOp = { op: "update", id: g.id, patch: { box, points, ...(on ? { [key]: on } : {}) }, ...(on ? {} : { unset: [key] }) };
  return { ...NOTHING, ops: withArrows(scene, [op]), sticks: on ? [on] : [] };
}

/** What gesture `g` does to `scene` (the drawing as it was at the press) with the pointer at `p`. */
export function stepOf(scene: Scene, g: Gesture, p: Pt, held: Held, zoom: number, look: Look): Step {
  switch (g.kind) {
    case "draw":
      return drawStep(scene, g, p, held, zoom, look);
    case "move":
      return moveStep(scene, g, p, held, zoom);
    case "resize":
      return resizeStep(scene, g, p, held, zoom);
    case "rotate": {
      const deg = rotateBy(g.a0, angleAt(g.c, p), held.shift);
      return { ...NOTHING, ops: withArrows(scene, rotateOps(scene, g.ids, g.c, deg)), says: { box: g.base, text: `${Math.round(deg)}°` } };
    }
    case "end":
      return endStep(scene, g, p, held, zoom);
    case "erase": {
      const ids = erased(scene, g.tap ? [...g.ids, g.tap] : [...g.ids]);
      return {
        ...NOTHING,
        ops: ids.map((id) => ({ op: "delete", id })),
        shows: ids.map((id) => ({ op: "update", id, patch: { style: { ...scene.layers[id]!.style, opacity: 0.2 } } })),
      };
    }
  }
}

/** The eraser is put down at `p`, with a reach of `pad`. */
export function eraseAt(scene: Scene, p: Pt, pad: number): Extract<Gesture, { kind: "erase" }> {
  const on = new Set<string>();
  for (let id = hitTest(scene, p, null, { x: 0, y: 0 }, pad, true); id; id = scene.layers[id]!.parent) if (scene.layers[id]!.kind === "frame") on.add(id);
  const g: Extract<Gesture, { kind: "erase" }> = { kind: "erase", ids: new Set(), on, tap: null };
  eraseOver(scene, g, p, pad);
  if (!g.ids.size) g.tap = hitTest(scene, p, null, { x: 0, y: 0 }, pad, true);
  return g;
}

/** The eraser passes `p`: it takes the top thing there, or every line, so dots on top of each other go together. */
export function eraseOver(scene: Scene, g: Extract<Gesture, { kind: "erase" }>, p: Pt, pad: number): void {
  const lines = new Set<string>();
  for (;;) {
    const id = hitTest(scene, p, null, { x: 0, y: 0 }, pad, true, true, (l) => lines.has(l));
    if (!id || g.on.has(id)) return;
    const line = "points" in scene.layers[id]!;
    if (line || !lines.size) g.ids.add(id);
    if (!line) return;
    lines.add(id);
  }
}

/** `ids` without what goes with another of them, and with each group that would be left empty. */
function erased(scene: Scene, ids: readonly string[]): string[] {
  const gone = new Set(ids.filter((id) => scene.layers[id]));
  for (const id of gone) {
    const up = scene.layers[id]!.parent;
    if (up && scene.layers[up]?.name === GROUP_NAME && scene.children[up]!.every((k) => gone.has(k))) gone.add(up);
  }
  const inGone = (id: string | null | undefined): boolean => !!id && (gone.has(id) || inGone(scene.layers[id]?.parent));
  return [...gone].filter((id) => !inGone(scene.layers[id]!.parent));
}

/** Where the box around `ids` turns with them: one turned layer has its handles on its own corners. */
export function handlesOf(scene: Scene, ids: readonly string[]): { box: Rect; turned: number } {
  const only = ids.length === 1 ? scene.layers[ids[0]!] : undefined;
  return { box: unionBox(scene, ids), turned: only?.box.rotation ?? 0 };
}

/** The pointer over a handle of a box turned by `deg`: the arrow that points the way it goes. */
export function cursorOf(h: Handle, deg: number): string {
  const at = { n: 0, ne: 45, e: 90, se: 135, s: 180, sw: 225, w: 270, nw: 315 }[h];
  return ["ns-resize", "nesw-resize", "ew-resize", "nwse-resize"][(((Math.round((at + deg) / 45) % 4) + 4) % 4) as 0 | 1 | 2 | 3]!;
}
