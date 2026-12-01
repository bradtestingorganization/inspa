/**
 * "Make this" to a lo-fi draft (P0-12, #449, #775; master doc › PF-Explore, "Sketch to lo-fi draft"): editor 2's sketch
 * marks (OV-12: rings, arrows, scribbles, words, in the frame's CSS px) as the marks `POST /api/sketch-drafts` takes
 * (boxes, arrows, pens, notes). A ring is a box (its bounding box), an arrow keeps its tail and head, a scribble is a
 * pen stroke and a word is a note. The route lays the boxes out from their own top-left, so frame px are what it wants.
 * Pure: the host sends them.
 */
import { bounds, type SketchMark } from "../overlay/sketch-marks.js";

/** One mark as the sketch-drafts route takes it (protocol `SketchDraftMarkSchema`). */
export type SketchDraftMark =
  | { kind: "box"; x: number; y: number; w: number; h: number }
  | { kind: "arrow"; from: { x: number; y: number }; to: { x: number; y: number } }
  | { kind: "pen"; points: { x: number; y: number }[] }
  | { kind: "note"; at: { x: number; y: number }; text: string };

/** The route's caps (protocol `MAX_SKETCH_MARKS`, `MAX_STROKE_POINTS`, `MAX_NOTE_TEXT`). */
const MAX_MARKS = 200;
const MAX_POINTS = 2000;
const MAX_NOTE = 300;

const pt = (p: { x: number; y: number }) => ({ x: Math.round(p.x), y: Math.round(p.y) });

/** One editor mark as a route mark, or null when it has nothing to give (an empty word, a ring with no size). */
export function toSketchDraftMark(m: SketchMark): SketchDraftMark | null {
  if (!m.points.length) return null;
  if (m.kind === "ring") {
    const b = bounds(m.points);
    const w = Math.round(b.width);
    const h = Math.round(b.height);
    return w > 0 && h > 0 ? { kind: "box", x: Math.round(b.x), y: Math.round(b.y), w, h } : null;
  }
  if (m.kind === "arrow") return m.points.length > 1 ? { kind: "arrow", from: pt(m.points[0]!), to: pt(m.points[m.points.length - 1]!) } : null;
  if (m.kind === "scribble") return { kind: "pen", points: m.points.slice(0, MAX_POINTS).map(pt) };
  const text = (m.text ?? "").trim().slice(0, MAX_NOTE);
  return text ? { kind: "note", at: pt(m.points[0]!), text } : null;
}

/** A frame's marks as the route takes them, capped at its limit. */
export function toSketchDraftMarks(marks: readonly SketchMark[]): SketchDraftMark[] {
  return marks
    .map(toSketchDraftMark)
    .filter((m): m is SketchDraftMark => m !== null)
    .slice(0, MAX_MARKS);
}

/** True when the marks hold a box: the route needs at least one ring to make a draft from. */
export const hasBox = (marks: readonly SketchMark[]): boolean => marks.some((m) => toSketchDraftMark(m)?.kind === "box");

/**
 * The draft's name from its frame's name: lower-case letters, digits and hyphens (core `isDraftName`), with a short
 * suffix so a second Make this on the same frame never meets the first one's name.
 */
export function sketchDraftName(frameName: string, suffix: string = Date.now().toString(36).slice(-4)): string {
  const base = frameName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/, "");
  return `${base || "sketch"}-${suffix.toLowerCase().replace(/[^a-z0-9]/g, "") || "x"}`;
}
