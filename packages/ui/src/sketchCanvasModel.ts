/**
 * Drawing on the empty canvas (Ink v8, change list H3): with the Pen on, a stroke started on empty canvas lands in a
 * sketch frame (a Scratch item of kind `sketch`, 1200 × 760, dotted paper) made around where it started; later marks
 * inside that frame belong to it, and the frame grows to hold them. The marks are @inspa/editor's (overlay/drawModel.ts: pen,
 * box, arrow, note), kept in the sketch's own coordinates so they move with it.
 *
 * Build turns the sketch into a draft (./scratchModel.ts): every closed shape (a box, or a stroke that ends where it
 * started) becomes a block in the same place, a note inside a shape names its block, and the prompt says where each
 * part is and what the arrows and other notes say. Pure; unit-tested (sketchCanvasModel.test.ts).
 */
import { isClosed, type Mark, markRect, MIN_DRAG, type Point, type Rect } from "@inspa/editor";
import { DRAFT_SIZE, draftPrompt, MAX_SKETCH_MARKS, type ScratchBlock, type ScratchItem } from "./scratchModel.js";

/** A new sketch's size, as the prototype's. */
export const SKETCH_SIZE = { w: 1200, h: 760 };
/** Room a sketch keeps around its marks, in canvas px: a mark nearer its edge grows it. */
export const SKETCH_MARGIN = 40;
/** A stroke started this close outside a sketch still goes into it. */
export const SKETCH_REACH = 40;
/** Where in a new sketch the stroke that made it starts (from its top-left). */
export const SKETCH_START = { x: 200, y: 160 };
/** A note's text size on the paper, in canvas px (the `--ip-fs-2xl` token); its width is estimated from its length. */
export const SKETCH_NOTE = { size: 24, char: 13 };
/** A closed shape smaller than this (either side, canvas px) is a scribble, not a block. */
const MIN_BLOCK = 16;
/** The smallest block a closed shape becomes in the draft. */
const MIN_DRAFT_BLOCK = 40;

let seq = 0;
const newId = () => `k${Date.now().toString(36)}${(seq++).toString(36)}`;

export const isSketch = (i: Pick<ScratchItem, "kind">) => i.kind === "sketch";
const marksOf = (s: ScratchItem): Mark[] => s.marks ?? [];

/** A mark's box, a note's estimated from its text (drawModel gives a note no size). */
export function sketchMarkRect(m: Mark): Rect {
  if (m.kind !== "note") return markRect(m);
  return { x: m.at.x, y: m.at.y, w: Math.max(SKETCH_NOTE.char, m.text.length * SKETCH_NOTE.char), h: Math.round(SKETCH_NOTE.size * 1.25) };
}

/** Where a mark starts: a stroke's first point, a box's corner, an arrow's tail, a note's place. */
export function markStart(m: Mark): Point {
  if (m.kind === "pen") return m.points[0]!;
  if (m.kind === "box") return { x: m.x, y: m.y };
  if (m.kind === "arrow") return m.from;
  return m.at;
}

export function translateMark(m: Mark, dx: number, dy: number): Mark {
  const at = (p: Point): Point => ({ x: p.x + dx, y: p.y + dy });
  if (m.kind === "pen") return { kind: "pen", points: m.points.map(at) };
  if (m.kind === "box") return { ...m, x: m.x + dx, y: m.y + dy };
  if (m.kind === "arrow") return { kind: "arrow", from: at(m.from), to: at(m.to) };
  return { ...m, at: at(m.at) };
}

/** The sketch a point (canvas coordinates) is in, or within `reach` of: the topmost (latest) one. */
export function sketchAt(items: readonly ScratchItem[], p: Point, reach = SKETCH_REACH): ScratchItem | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const s = items[i]!;
    if (isSketch(s) && p.x >= s.x - reach && p.y >= s.y - reach && p.x <= s.x + s.w + reach && p.y <= s.y + s.h + reach) return s;
  }
  return undefined;
}

/** "Sketch 1", "Sketch 2", … : a name no sketch has yet. */
export function nextSketchName(items: readonly ScratchItem[]): string {
  const names = new Set(items.filter(isSketch).map((s) => s.name));
  let n = items.filter(isSketch).length + 1;
  while (names.has(`Sketch ${n}`)) n++;
  return `Sketch ${n}`;
}

/** A new, empty sketch around `at` (canvas coordinates): `at` is `SKETCH_START` in from its top-left. */
export function newSketchAt(items: readonly ScratchItem[], at: Point): { items: ScratchItem[]; id: string } {
  const id = newId();
  const s: ScratchItem = {
    id,
    kind: "sketch",
    x: Math.round(at.x - SKETCH_START.x),
    y: Math.round(at.y - SKETCH_START.y),
    ...SKETCH_SIZE,
    name: nextSketchName(items),
    marks: [],
  };
  return { items: [...items, s], id };
}

/**
 * Grow a sketch so `r` (in its own coordinates) keeps `SKETCH_MARGIN` from every edge. It grows right and down by
 * getting bigger; left and up by moving the frame, its marks shifted back so they stay where they are on the canvas.
 */
export function fitSketch(s: ScratchItem, r: Rect): ScratchItem {
  const left = Math.max(0, Math.ceil(SKETCH_MARGIN - r.x));
  const top = Math.max(0, Math.ceil(SKETCH_MARGIN - r.y));
  const w = Math.max(s.w + left, Math.ceil(r.x + left + r.w + SKETCH_MARGIN));
  const h = Math.max(s.h + top, Math.ceil(r.y + top + r.h + SKETCH_MARGIN));
  if (!left && !top && w === s.w && h === s.h) return s;
  return { ...s, x: s.x - left, y: s.y - top, w, h, marks: left || top ? marksOf(s).map((m) => translateMark(m, left, top)) : marksOf(s) };
}

/**
 * Add a mark drawn in canvas coordinates to the sketch `id`, or (no `id`, or not a sketch) to a new sketch made where
 * the mark starts. The mark is kept in the sketch's coordinates and the sketch grows to hold it. A full sketch
 * (`MAX_SKETCH_MARKS`) takes no more.
 */
export function addSketchMark(items: readonly ScratchItem[], id: string | null, mark: Mark): { items: ScratchItem[]; id: string } {
  let list = [...items];
  let target = id ? list.find((i) => i.id === id && isSketch(i)) : undefined;
  if (!target) {
    const made = newSketchAt(list, markStart(mark));
    list = made.items;
    target = list.find((i) => i.id === made.id)!;
  }
  if (marksOf(target).length >= MAX_SKETCH_MARKS) return { items: list, id: target.id };
  const local = translateMark(mark, -target.x, -target.y);
  const grown = fitSketch({ ...target, marks: [...marksOf(target), local] }, sketchMarkRect(local));
  const sid = target.id;
  return { items: list.map((i) => (i.id === sid ? grown : i)), id: sid };
}

/** Take back the last mark of the sketch `id` (else of the last sketch that has marks). `id` is the sketch it came off, or null. */
export function undoSketchMark(items: readonly ScratchItem[], id?: string | null): { items: ScratchItem[]; id: string | null } {
  const has = (i: ScratchItem) => isSketch(i) && marksOf(i).length > 0;
  const s = (id ? items.find((i) => i.id === id && has(i)) : undefined) ?? [...items].reverse().find(has);
  if (!s) return { items: [...items], id: null };
  return { items: items.map((i) => (i.id === s.id ? { ...i, marks: marksOf(i).slice(0, -1) } : i)), id: s.id };
}

/** Does this mark enclose an area: a box, or a freehand stroke that ends where it started (a circle, a lasso)? */
export function isClosedShape(m: Mark): boolean {
  if (m.kind === "box") return m.w >= MIN_BLOCK && m.h >= MIN_BLOCK;
  if (m.kind !== "pen" || !isClosed(m.points)) return false;
  const r = markRect(m);
  return r.w >= MIN_BLOCK && r.h >= MIN_BLOCK && Math.max(r.w, r.h) >= MIN_DRAG * 4;
}

export interface SketchSummary {
  marks: number;
  /** Closed shapes: what becomes blocks. */
  boxes: number;
  notes: number;
  other: number;
}

export function sketchSummary(s: ScratchItem): SketchSummary {
  const ms = marksOf(s);
  const boxes = ms.filter(isClosedShape).length;
  const notes = ms.filter((m) => m.kind === "note").length;
  return { marks: ms.length, boxes, notes, other: ms.length - boxes - notes };
}

const inRect = (p: Point, r: Rect, slack = 10) => p.x >= r.x - slack && p.y >= r.y - slack && p.x <= r.x + r.w + slack && p.y <= r.y + r.h + slack;
const byPlace = (a: Rect, b: Rect) => a.y - b.y || a.x - b.x;

/** The closed shapes, top to bottom, with the notes written inside each one (its label): block 1, 2, … of the prompt. */
export function sketchShapes(s: ScratchItem): Array<{ rect: Rect; label: string }> {
  const ms = marksOf(s);
  const notes = ms.filter((m): m is Extract<Mark, { kind: "note" }> => m.kind === "note");
  return ms
    .filter(isClosedShape)
    .map((m) => markRect(m))
    .sort(byPlace)
    .map((rect) => ({
      rect,
      label: notes
        .filter((n) => inRect(n.at, rect))
        .map((n) => n.text.trim())
        .filter(Boolean)
        .join("; "),
    }));
}

/**
 * The draft's blocks (the "turn closed shapes into blocks" step): each closed shape in the same place, scaled from the
 * sketch's size to a draft's, named by the notes written inside it.
 */
export function sketchBlocks(s: ScratchItem): ScratchBlock[] {
  const kx = DRAFT_SIZE.w / Math.max(1, s.w);
  const ky = DRAFT_SIZE.h / Math.max(1, s.h);
  return sketchShapes(s).map(({ rect, label }, i) => {
    const x = Math.max(0, Math.min(DRAFT_SIZE.w - MIN_DRAFT_BLOCK, Math.round(rect.x * kx)));
    const y = Math.max(0, Math.min(DRAFT_SIZE.h - MIN_DRAFT_BLOCK, Math.round(rect.y * ky)));
    return {
      id: `b${i + 1}`,
      label,
      x,
      y,
      w: Math.max(MIN_DRAFT_BLOCK, Math.min(DRAFT_SIZE.w - x, Math.round(rect.w * kx))),
      h: Math.max(MIN_DRAFT_BLOCK, Math.min(DRAFT_SIZE.h - y, Math.round(rect.h * ky))),
    };
  });
}

/** The sketch as a draft frame in its place: its closed shapes are the draft's blocks, ready to name and Build. */
export function sketchToDraft(s: ScratchItem): ScratchItem {
  return { id: `d${s.id}`, kind: "draft", x: s.x, y: s.y, ...DRAFT_SIZE, name: s.name?.trim() || "New screen", blocks: sketchBlocks(s) };
}

const pct = (v: number, of: number) => `${Math.round((v / Math.max(1, of)) * 100)}%`;

/**
 * What Build asks the agent for: the draft's prompt (its name and named blocks, top to bottom, as core's
 * `draftPrompt`), then the sketch itself: where each block is as parts of the screen's width and height, the notes
 * outside the blocks, the arrows (between which blocks) and how many other strokes there are.
 */
export function sketchPrompt(s: ScratchItem): string {
  const parts = sketchShapes(s);
  const blocks = sketchBlocks(s);
  const base = draftPrompt({ name: s.name?.trim() || "New screen", blocks });
  const ms = marksOf(s);
  const lines: string[] = parts.map(
    ({ rect, label }, i) =>
      `block ${i + 1} at ${pct(rect.x, s.w)} from the left and ${pct(rect.y, s.h)} from the top, ${pct(rect.w, s.w)} wide and ${pct(rect.h, s.h)} tall${label ? ` (“${label}”)` : ""}`,
  );
  const blockAt = (p: Point) => parts.findIndex(({ rect }) => inRect(p, rect, 0));
  const where = (p: Point) => {
    const i = blockAt(p);
    return i >= 0 ? `block ${i + 1}` : `${pct(p.x, s.w)} across, ${pct(p.y, s.h)} down`;
  };
  for (const m of ms) {
    if (m.kind === "note" && !parts.some(({ rect }) => inRect(m.at, rect))) lines.push(`a note “${m.text.trim()}” at ${where(m.at)}`);
    else if (m.kind === "arrow") lines.push(`an arrow from ${where(m.from)} to ${where(m.to)}`);
  }
  const strokes = ms.filter((m) => m.kind === "pen" && !isClosedShape(m)).length;
  if (strokes) lines.push(`${strokes} other freehand stroke${strokes === 1 ? "" : "s"} (lines, underlines or crossings-out)`);
  return lines.length ? `${base} It was sketched by hand on the canvas, as parts of the screen: ${lines.join("; ")}.` : base;
}
