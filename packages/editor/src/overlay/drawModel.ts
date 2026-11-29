/**
 * Draw on the page (#734): the designer sketches freehand strokes, boxes, arrows and text notes
 * over the live screen, then sends a prompt. Pure: the marks, their undo/redo history, which
 * element each mark is on (hit-testing against the overlay's `inspa:boxes`), and what the edit
 * request carries. Unit-tested; the canvas painting is in DrawLayer.tsx.
 *
 * Coordinates are the app frame's viewport CSS pixels at the time of drawing (the draw layer sits
 * over the frame at its logical size, so zoom doesn't matter).
 */
import type { MarkBox } from "@inspa/protocol";

export interface Point {
  x: number;
  y: number;
}

export type DrawTool = "pen" | "box" | "arrow" | "note";

export const DRAW_TOOLS: ReadonlyArray<{ id: DrawTool; label: string; title: string }> = [
  { id: "pen", label: "Pen", title: "Freehand: circle or underline what you mean" },
  { id: "box", label: "Box", title: "Box: drag a rectangle around an area" },
  { id: "arrow", label: "Arrow", title: "Arrow: drag from where to where" },
  { id: "note", label: "Note", title: "Note: click to type a note on the page" },
];

export type Mark =
  | { kind: "pen"; points: Point[] }
  | { kind: "box"; x: number; y: number; w: number; h: number }
  | { kind: "arrow"; from: Point; to: Point }
  | { kind: "note"; at: Point; text: string };

/** At most this many marks go with one prompt. */
export const MAX_MARKS = 20;
/** Longest note text. */
export const MAX_NOTE_TEXT = 300;
/** A drag shorter than this (px) is a click, not a box or an arrow. */
export const MIN_DRAG = 6;

/* ---------- Undo / redo ---------- */

export interface DrawState {
  marks: Mark[];
  /** Undone marks, the most recently undone last (Redo puts it back). */
  undone: Mark[];
}

export const EMPTY_DRAWING: DrawState = { marks: [], undone: [] };

export function addMark(s: DrawState, m: Mark): DrawState {
  if (s.marks.length >= MAX_MARKS) return s;
  return { marks: [...s.marks, m], undone: [] };
}

export function undoMark(s: DrawState): DrawState {
  const last = s.marks[s.marks.length - 1];
  return last ? { marks: s.marks.slice(0, -1), undone: [...s.undone, last] } : s;
}

export function redoMark(s: DrawState): DrawState {
  const next = s.undone[s.undone.length - 1];
  return next ? { marks: [...s.marks, next], undone: s.undone.slice(0, -1) } : s;
}

/* ---------- Building marks from a gesture ---------- */

/** A box from two corners (any drag direction), or null when the drag was too small. */
export function boxFrom(a: Point, b: Point): Extract<Mark, { kind: "box" }> | null {
  const w = Math.abs(b.x - a.x);
  const h = Math.abs(b.y - a.y);
  if (w < MIN_DRAG && h < MIN_DRAG) return null;
  return { kind: "box", x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w, h };
}

export function arrowFrom(a: Point, b: Point): Extract<Mark, { kind: "arrow" }> | null {
  return Math.hypot(b.x - a.x, b.y - a.y) < MIN_DRAG ? null : { kind: "arrow", from: a, to: b };
}

/** A freehand stroke, or null when it is a click. Points closer than 2px to the previous one are dropped. */
export function penFrom(points: Point[]): Extract<Mark, { kind: "pen" }> | null {
  const kept: Point[] = [];
  for (const p of points) {
    const prev = kept[kept.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) >= 2) kept.push({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 });
  }
  if (kept.length < 2) return null;
  const b = bounds(kept);
  return b.w < MIN_DRAG && b.h < MIN_DRAG ? null : { kind: "pen", points: kept };
}

/* ---------- Hit-testing ---------- */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function bounds(points: readonly Point[]): Rect {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** A mark's bounding rect. */
export function markRect(m: Mark): Rect {
  switch (m.kind) {
    case "box":
      return { x: m.x, y: m.y, w: m.w, h: m.h };
    case "pen":
      return bounds(m.points);
    case "arrow":
      return bounds([m.from, m.to]);
    case "note":
      return { x: m.at.x, y: m.at.y, w: 0, h: 0 };
  }
}

const area = (b: Pick<MarkBox, "width" | "height">) => b.width * b.height;
const contains = (b: MarkBox, p: Point) => p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;

/** The innermost element under a point: the smallest box containing it (later = deeper on a tie). */
export function elementAt(p: Point, boxes: readonly MarkBox[]): MarkBox | null {
  let best: MarkBox | null = null;
  for (const b of boxes) if (contains(b, p) && (!best || area(b) <= area(best))) best = b;
  return best;
}

/** Share of the box's area inside the rect (0–1). */
function insideShare(b: MarkBox, r: Rect): number {
  const w = Math.min(b.x + b.width, r.x + r.w) - Math.max(b.x, r.x);
  const h = Math.min(b.y + b.height, r.y + r.h) - Math.max(b.y, r.y);
  return w > 0 && h > 0 && area(b) > 0 ? (w * h) / area(b) : 0;
}

/** At least this share of an element must be inside a drawn shape for it to count as circled. */
export const ENCLOSED = 0.8;

/**
 * The element a box (or a circle) was drawn around: the largest element mostly inside it.
 * When nothing fits inside (a box drawn on part of a big element), the innermost element
 * under its centre.
 */
export function elementIn(r: Rect, boxes: readonly MarkBox[]): MarkBox | null {
  let best: MarkBox | null = null;
  for (const b of boxes) if (insideShare(b, r) >= ENCLOSED && (!best || area(b) > area(best))) best = b;
  return best ?? elementAt({ x: r.x + r.w / 2, y: r.y + r.h / 2 }, boxes);
}

/** A freehand stroke that ends near where it started encloses something (a circle, a lasso). */
export function isClosed(points: readonly Point[]): boolean {
  if (points.length < 3) return false;
  const a = points[0]!;
  const z = points[points.length - 1]!;
  const b = bounds(points);
  const gap = Math.hypot(z.x - a.x, z.y - a.y);
  return gap <= Math.max(24, 0.3 * Math.hypot(b.w, b.h));
}

/**
 * The element a mark is on. A box or a closed stroke: the element drawn around. An arrow: the
 * element its head points at (else its tail). An open stroke (an underline, a cross-out): the
 * element under its middle point. A note: the element it was put on.
 */
export function hitTest(m: Mark, boxes: readonly MarkBox[]): MarkBox | null {
  switch (m.kind) {
    case "box":
      return elementIn(markRect(m), boxes);
    case "pen":
      if (isClosed(m.points)) return elementIn(markRect(m), boxes);
      return elementAt(m.points[Math.floor(m.points.length / 2)]!, boxes) ?? elementAt(m.points[0]!, boxes);
    case "arrow":
      return elementAt(m.to, boxes) ?? elementAt(m.from, boxes);
    case "note":
      return elementAt(m.at, boxes);
  }
}

/* ---------- What the edit request carries ---------- */

/** One mark as the agent gets it: numbered as on the screenshot, with the element it is on. */
export interface DrawnMark {
  n: number;
  kind: Mark["kind"];
  /** A note's text. */
  text?: string;
  /** The element under the mark (`file:line:col`), its call site for a component instance. */
  src?: string;
  component?: string;
  tag?: string;
  /** The mark's bounding box on the screenshot, in CSS px. */
  rect: { x: number; y: number; width: number; height: number };
}

/** The marks with their elements, numbered from 1 in drawing order. */
export function drawnMarks(marks: readonly Mark[], boxes: readonly MarkBox[]): DrawnMark[] {
  return marks.map((m, i) => {
    const r = markRect(m);
    const hit = hitTest(m, boxes);
    return {
      n: i + 1,
      kind: m.kind,
      ...(m.kind === "note" ? { text: m.text.slice(0, MAX_NOTE_TEXT) } : {}),
      ...(hit ? { src: hit.usage ?? hit.src, tag: hit.tag, ...(hit.component ? { component: hit.component } : {}) } : {}),
      rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.w), height: Math.round(r.h) },
    };
  });
}

/** The edit's element when nothing is selected: the first marked element. */
export function drawSelection(marks: readonly DrawnMark[]): { src: string; component?: string; tag?: string } | null {
  const m = marks.find((d) => d.src);
  return m ? { src: m.src!, ...(m.component ? { component: m.component } : {}), ...(m.tag ? { tag: m.tag } : {}) } : null;
}

/** Chip text: `3 marks on <InvoiceTable>, <Button>`. */
export function drawingChip(marks: readonly DrawnMark[] | null, count: number): string {
  const n = `${count} mark${count === 1 ? "" : "s"}`;
  if (!marks) return n;
  const names = [...new Set(marks.filter((m) => m.src).map((m) => `<${m.component || m.tag || "element"}>`))];
  return names.length ? `${n} on ${names.slice(0, 3).join(", ")}${names.length > 3 ? "…" : ""}` : n;
}

/** Arrow head points (two short lines back from the tip), for painting. */
export function arrowHead(from: Point, to: Point, size = 12): [Point, Point] {
  const a = Math.atan2(to.y - from.y, to.x - from.x);
  const side = (d: number) => ({ x: to.x - size * Math.cos(a + d), y: to.y - size * Math.sin(a + d) });
  return [side(Math.PI / 7), side(-Math.PI / 7)];
}

/** Where a mark's number badge goes: its top-left corner. */
export function badgeAt(m: Mark): Point {
  const r = markRect(m);
  return { x: r.x, y: r.y };
}

/* ---------- Saved marks (a sketch on the canvas, Ink v8 H3) ---------- */

/** Most points one saved freehand stroke keeps. */
export const MAX_PEN_POINTS = 2000;

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const point = (v: unknown): Point | null => {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  return o && num(o.x) && num(o.y) ? { x: o.x, y: o.y } : null;
};

/** Well-formed marks from untrusted JSON (a sketch saved in the canvas layout); anything else is dropped. */
export function parseMarks(v: unknown, max = Infinity): Mark[] {
  const out: Mark[] = [];
  for (const raw of Array.isArray(v) ? (v as unknown[]) : []) {
    if (out.length >= max) break;
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    if (o.kind === "pen") {
      const points = (Array.isArray(o.points) ? (o.points as unknown[]) : [])
        .slice(0, MAX_PEN_POINTS)
        .map(point)
        .filter((p): p is Point => !!p);
      if (points.length >= 2) out.push({ kind: "pen", points });
    } else if (o.kind === "box") {
      if (num(o.x) && num(o.y) && num(o.w) && num(o.h) && o.w >= 0 && o.h >= 0) out.push({ kind: "box", x: o.x, y: o.y, w: o.w, h: o.h });
    } else if (o.kind === "arrow") {
      const from = point(o.from);
      const to = point(o.to);
      if (from && to) out.push({ kind: "arrow", from, to });
    } else if (o.kind === "note") {
      const at = point(o.at);
      const text = typeof o.text === "string" ? o.text.trim().slice(0, MAX_NOTE_TEXT) : "";
      if (at && text) out.push({ kind: "note", at, text });
    }
  }
  return out;
}
