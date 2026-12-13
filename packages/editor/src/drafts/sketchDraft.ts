/**
 * "Make this" on a drawing (P0-12, #449, #1149; master doc › PF-Explore "Sketch to lo-fi draft", E16 OV-12 and DR-12):
 * the drawn layers picked on the canvas as the marks `POST /api/sketch-drafts` takes (boxes, arrows, pens, notes).
 * A rect, ellipse or frame is a box, a line or an arrow keeps its two ends, a pencil stroke is a pen, a text is a text
 * (drawn as text in the draft; inside a rect the route reads it as the box's label) and a sticky note is a note (an
 * instruction listed on the draft, never drawn, #1795). Everything
 * is in canvas px with the parents' offsets applied (`absOrigin`); a picked frame brings the layers drawn in it.
 * Pure: the selection bar gates on `hasBox` and the host sends the marks.
 */
import type { Layer, Scene } from "@inspa/protocol";
import { absOrigin } from "../scene/draw.js";

/** One mark as the sketch-drafts route takes it (protocol `SketchDraftMarkSchema`). */
export type SketchDraftMark =
  | { kind: "box"; x: number; y: number; w: number; h: number }
  | {
      kind: "arrow";
      from: { x: number; y: number };
      to: { x: number; y: number };
    }
  | { kind: "pen"; points: { x: number; y: number }[] }
  | { kind: "note"; at: { x: number; y: number }; text: string }
  | { kind: "text"; x: number; y: number; w: number; h: number; text: string };

/** The route's caps (protocol `MAX_SKETCH_MARKS`, `MAX_STROKE_POINTS`, `MAX_NOTE_TEXT`). */
const MAX_MARKS = 200;
const MAX_POINTS = 2000;
const MAX_NOTE = 300;

const pt = (x: number, y: number) => ({ x: Math.round(x), y: Math.round(y) });

/** One drawn layer as a route mark, or null when it gives nothing (an empty note, a box with no size, an image). */
export function layerMark(scene: Scene, l: Layer): SketchDraftMark | null {
  const o = absOrigin(scene, l.id);
  switch (l.kind) {
    case "rect":
    case "ellipse":
    case "frame": {
      const w = Math.round(l.box.w);
      const h = Math.round(l.box.h);
      return w > 0 && h > 0 ? { kind: "box", x: Math.round(o.x), y: Math.round(o.y), w, h } : null;
    }
    case "line":
    case "arrow": {
      const [a, b] = l.points;
      return {
        kind: "arrow",
        from: pt(o.x + a[0], o.y + a[1]),
        to: pt(o.x + b[0], o.y + b[1]),
      };
    }
    case "pencil":
      return l.points.length > 1
        ? {
            kind: "pen",
            points: l.points.slice(0, MAX_POINTS).map(([x, y]) => pt(o.x + x, o.y + y)),
          }
        : null;
    case "text": {
      // A drawn text stays text in the draft, where it was drawn (#1795); inside a box the route reads it as its label.
      const text = (l.text ?? "").trim().slice(0, MAX_NOTE);
      return text
        ? { kind: "text", x: Math.round(o.x), y: Math.round(o.y), w: Math.max(0, Math.round(l.box.w)), h: Math.max(0, Math.round(l.box.h)), text }
        : null;
    }
    case "note": {
      const text = (l.text ?? "").trim().slice(0, MAX_NOTE);
      return text
        ? {
            kind: "note",
            at: pt(o.x + Math.min(4, l.box.w / 2), o.y + Math.min(4, l.box.h / 2)),
            text,
          }
        : null;
    }
    default:
      return null;
  }
}

/** The picked layers and every layer drawn inside a picked frame, each once, hidden ones left out. */
export function pickedWithChildren(scene: Scene, ids: readonly string[]): Layer[] {
  const out: Layer[] = [];
  const seen = new Set<string>();
  const walk = (id: string) => {
    const l = scene.layers[id];
    if (!l || l.hidden || seen.has(id)) return;
    seen.add(id);
    out.push(l);
    for (const kid of scene.children[id] ?? []) walk(kid);
  };
  for (const id of ids) walk(id);
  return out;
}

/** The picked drawing as the route's marks, capped at its limit. */
export function toSketchDraftMarks(scene: Scene, ids: readonly string[]): SketchDraftMark[] {
  return pickedWithChildren(scene, ids)
    .map((l) => layerMark(scene, l))
    .filter((m): m is SketchDraftMark => m !== null)
    .slice(0, MAX_MARKS);
}

/** True when the marks hold a box: the route refuses a drawing without one (`nothing-to-make`), so Make this hides. */
export const hasBox = (marks: readonly SketchDraftMark[]): boolean => marks.some((m) => m.kind === "box");

/** The marks' bounds in canvas px, or null for none. */
export function marksBounds(marks: readonly SketchDraftMark[]): { x: number; y: number; w: number; h: number } | null {
  const xs: number[] = [];
  const ys: number[] = [];
  const add = (x: number, y: number) => {
    xs.push(x);
    ys.push(y);
  };
  for (const m of marks) {
    if (m.kind === "box") {
      add(m.x, m.y);
      add(m.x + m.w, m.y + m.h);
    } else if (m.kind === "arrow") {
      add(m.from.x, m.from.y);
      add(m.to.x, m.to.y);
    } else if (m.kind === "pen") for (const p of m.points) add(p.x, p.y);
    else if (m.kind === "text") {
      add(m.x, m.y);
      add(m.x + m.w, m.y + m.h);
    }
    else add(m.at.x, m.at.y);
  }
  if (!xs.length) return null;
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** The frame the drawing sits over: the one holding the centre of its bounds (the topmost, last, wins), or null. */
export function drawnOver<F extends { id: string; x: number; y: number; w: number; h: number }>(
  frames: readonly F[],
  marks: readonly SketchDraftMark[],
): F | null {
  const b = marksBounds(marks);
  if (!b) return null;
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  for (let i = frames.length - 1; i >= 0; i--) {
    const f = frames[i]!;
    if (cx >= f.x && cy >= f.y && cx <= f.x + f.w && cy <= f.y + f.h) return f;
  }
  return null;
}

/**
 * The draft's name from the frame or screen it was drawn on: lower-case letters, digits and hyphens (core
 * `isDraftName`), with a short suffix so a second Make this on the same drawing never meets the first one's name.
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
