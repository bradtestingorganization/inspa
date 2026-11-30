/**
 * OV-12 Sketch marks (master doc › E06 Overlay): the Sketch tool (P, Esc done) draws circles, arrows and scribbles in
 * note orange over the live app. Each mark attaches to the element under it (from the cached box tree, hit.ts) and
 * joins the next prompt as a mark: the composer (E10 CM-6, "2 marks") reads them with `useSketchMarks()` and takes
 * them with `takeSketchMarks()`, which clears them from the canvas and keeps them in the store's history. Outside
 * Sketch the marks fade to 40% (the kit's `.k-sketch--faded`).
 *
 * This file is pure: the stroke's kind, its attachment and the per-person store. Sketch.tsx draws them.
 * (Named sketch-marks.ts, not sketch.ts, so it can't collide with Sketch.tsx on a case-insensitive file system.)
 */
import { useContext, useSyncExternalStore } from "react";
import { createStore, type StoreApi } from "zustand/vanilla";
import { hitTest, nameOf, type BoxTree } from "./hit.js";
import { OverlayContext, type OverlayStore } from "./selection.js";

export interface SketchPoint {
  x: number;
  y: number;
}

export type SketchKind = "ring" | "arrow" | "scribble" | "word";

/** The element a mark is about: written at `src`, the `nth` there, named as the chip names it. */
export interface SketchTarget {
  src: string;
  nth: number;
  name: string;
}

export interface SketchMark {
  id: string;
  kind: SketchKind;
  frameId: string;
  /** In the frame's CSS px. A ring keeps its bounding box's corners; an arrow its tail and head. */
  points: SketchPoint[];
  target: SketchTarget | null;
  /** A word mark's text ("louder"), written where it was clicked (its one point). */
  text?: string;
}

/** Strokes shorter than this (frame CSS px) are a click, not a mark. */
export const MIN_STROKE = 6;

function length(points: readonly SketchPoint[]): number {
  let n = 0;
  for (let i = 1; i < points.length; i++) n += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
  return n;
}

export function bounds(points: readonly SketchPoint[]): { x: number; y: number; width: number; height: number } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * What a stroke is: a loop that ends near its start is a ring, a nearly straight one an arrow, anything else a
 * scribble. Too short a stroke is nothing (null).
 */
export function classify(points: readonly SketchPoint[]): Exclude<SketchKind, "word"> | null {
  if (points.length < 2) return null;
  const len = length(points);
  if (len < MIN_STROKE) return null;
  const a = points[0]!;
  const b = points[points.length - 1]!;
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  const box = bounds(points);
  const span = Math.max(box.width, box.height);
  if (chord / len >= 0.85) return "arrow";
  if (chord <= span * 0.3 && Math.min(box.width, box.height) >= span * 0.3) return "ring";
  return "scribble";
}

/** The point a mark is about: an arrow's head, else the middle of what it covers. */
export function anchorOf(kind: SketchKind, points: readonly SketchPoint[]): SketchPoint {
  if (kind === "arrow") return points[points.length - 1]!;
  const b = bounds(points);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** The element under `p` in a frame's box tree (the top-level one the hover would outline), or null. */
export function attach(tree: BoxTree | undefined, p: SketchPoint): SketchTarget | null {
  if (!tree) return null;
  const n = hitTest(tree, p.x, p.y, false);
  if (!n) return null;
  let nth = 0;
  for (let k = 0; k < n.i; k++) if (tree.nodes[k]!.box.src === n.box.src) nth++;
  return { src: n.box.src, nth, name: nameOf(tree, n) };
}

/** Keeps every `step`th point (and the last), so a long scribble stays a small path. */
export function simplify(points: readonly SketchPoint[], minGap = 2): SketchPoint[] {
  if (points.length <= 2) return points.slice();
  const out: SketchPoint[] = [points[0]!];
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]!;
    const q = out[out.length - 1]!;
    if (Math.hypot(p.x - q.x, p.y - q.y) >= minGap) out.push(p);
  }
  out.push(points[points.length - 1]!);
  return out;
}

/** A finished stroke as a mark (null when it was too short to be one). */
export function makeMark(id: string, frameId: string, stroke: readonly SketchPoint[], tree: BoxTree | undefined): SketchMark | null {
  const kind = classify(stroke);
  if (!kind) return null;
  const target = attach(tree, anchorOf(kind, stroke));
  const points =
    kind === "arrow"
      ? [stroke[0]!, stroke[stroke.length - 1]!]
      : kind === "ring"
        ? (() => {
            const b = bounds(stroke);
            return [
              { x: b.x, y: b.y },
              { x: b.x + b.width, y: b.y + b.height },
            ];
          })()
        : simplify(stroke);
  return { id, kind, frameId, points, target };
}

/** A word typed where Sketch was clicked, attached to the element there (null when there are no words). */
export function makeWord(id: string, frameId: string, at: SketchPoint, text: string, tree: BoxTree | undefined): SketchMark | null {
  const t = text.trim();
  if (!t) return null;
  return { id, kind: "word", frameId, points: [at], target: attach(tree, at), text: t };
}

/** The SVG path of an arrow: the shaft, and a two-stroke head at its end. */
export function arrowPath(points: readonly SketchPoint[], head = 10): string {
  const a = points[0]!;
  const b = points[points.length - 1]!;
  const t = Math.atan2(b.y - a.y, b.x - a.x);
  const l = { x: b.x - head * Math.cos(t - Math.PI / 6), y: b.y - head * Math.sin(t - Math.PI / 6) };
  const r = { x: b.x - head * Math.cos(t + Math.PI / 6), y: b.y - head * Math.sin(t + Math.PI / 6) };
  const f = (n: number) => Math.round(n * 10) / 10;
  return `M${f(a.x)} ${f(a.y)}L${f(b.x)} ${f(b.y)}M${f(l.x)} ${f(l.y)}L${f(b.x)} ${f(b.y)}L${f(r.x)} ${f(r.y)}`;
}

export function scribblePath(points: readonly SketchPoint[]): string {
  const f = (n: number) => Math.round(n * 10) / 10;
  return points.map((p, i) => `${i ? "L" : "M"}${f(p.x)} ${f(p.y)}`).join("");
}

/** Whether a mark draws faded: everywhere outside the Sketch tool. */
export function faded(sketching: boolean): boolean {
  return !sketching;
}

export interface SketchTaken {
  at: number;
  marks: SketchMark[];
}

export interface SketchState {
  /** The Sketch tool is on (P); Esc turns it off. */
  on: boolean;
  /** The marks waiting for the next prompt. */
  marks: SketchMark[];
  /** Marks a run took, newest last (History lists them once SF-10 lands). */
  history: SketchTaken[];
  setOn(on: boolean): void;
  add(mark: SketchMark): void;
  /** The waiting marks (only those on `frameIds`, when given), handed to a run: they leave the canvas and go into history. */
  take(frameIds?: readonly string[]): SketchMark[];
}

export type SketchStore = StoreApi<SketchState>;

export function createSketchStore(now: () => number = Date.now): SketchStore {
  return createStore<SketchState>((set, get) => ({
    on: false,
    marks: [],
    history: [],
    setOn: (on) => {
      if (get().on !== on) set({ on });
    },
    add: (mark) => set((s) => ({ marks: [...s.marks, mark] })),
    take: (frameIds) => {
      const all = get().marks;
      const marks = frameIds ? all.filter((m) => frameIds.includes(m.frameId)) : all;
      if (!marks.length) return [];
      set((s) => ({ marks: s.marks.filter((m) => !marks.includes(m)), history: [...s.history, { at: now(), marks }] }));
      return marks;
    },
  }));
}

const stores = new WeakMap<OverlayStore, SketchStore>();

/** The sketch store that goes with an editor's overlay store (one per editor, made on first use). */
export function sketchOf(overlay: OverlayStore): SketchStore {
  let s = stores.get(overlay);
  if (!s) {
    s = createSketchStore();
    stores.set(overlay, s);
  }
  return s;
}

/** Hands the waiting marks (only those on `frameIds`, when given) to a run and clears them from the canvas (they stay in history). */
export function takeSketchMarks(overlay: OverlayStore, frameIds?: readonly string[]): SketchMark[] {
  return sketchOf(overlay).getState().take(frameIds);
}

const NONE: SketchMark[] = [];
const noSub = () => () => {};
const none = () => NONE;

/** The marks waiting for the next prompt, live (for the composer's "2 marks"); empty outside an editor. */
export function useSketchMarks(): readonly SketchMark[] {
  const overlay = useContext(OverlayContext);
  const store = overlay ? sketchOf(overlay) : null;
  return useSyncExternalStore(store ? store.subscribe : noSub, store ? () => store.getState().marks : none, store ? () => store.getState().marks : none);
}
