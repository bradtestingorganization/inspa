/**
 * CM-6 (#1515): the marks a prompt takes. A mark is something drawn on the canvas over a live screen (E16: "draw on top
 * of a live frame as an annotation"): a top-level layer of the canvas scene, not a drawn frame, whose centre is on a live
 * frame (in the app: a route, not a draft or an option). Each goes to the one frame its centre is on, in that frame's own
 * CSS px, numbered from 1 as the agent gets it (`POST /api/edit { marks }`, at most MAX_DRAWN_MARKS). Pure.
 */
import type { Layer, Scene } from "@inspa/protocol";
import type { Frame } from "../doc.js";
import { MAX_MARKS, MAX_NOTE_TEXT, type DrawnMark } from "../overlay/drawModel.js";

/** A frame that is in the app (a live route), the same screens an open run names as visible. */
export const isLiveFrame = (f: Pick<Frame, "id" | "route" | "draft">): boolean =>
  !f.draft && !f.id.startsWith("option-") && f.route.startsWith("/") && !f.route.startsWith("//");

const KIND: Partial<Record<Layer["kind"], DrawnMark["kind"]>> = {
  pencil: "pen",
  path: "pen",
  rect: "box",
  ellipse: "box",
  image: "box",
  component: "box",
  line: "arrow",
  arrow: "arrow",
  note: "note",
  text: "note",
};

const inside = (f: Pick<Frame, "x" | "y" | "w" | "h">, x: number, y: number) => x >= f.x && x <= f.x + f.w && y >= f.y && y <= f.y + f.h;

/** The live frame a layer's centre is on, if any. */
function frameOf(l: Layer, frames: readonly Frame[]): Frame | undefined {
  const cx = l.box.x + l.box.w / 2;
  const cy = l.box.y + l.box.h / 2;
  return frames.find((f) => isLiveFrame(f) && inside(f, cx, cy));
}

/** One layer as the agent gets it, on `frame`. */
function markOf(l: Layer, frame: Frame, n: number): DrawnMark | null {
  const kind = KIND[l.kind];
  if (!kind) return null;
  const text = l.kind === "note" || l.kind === "text" ? l.text.replace(/\s+/g, " ").trim().slice(0, MAX_NOTE_TEXT) : "";
  return {
    n,
    kind,
    ...(text ? { text } : {}),
    rect: { x: Math.round(l.box.x - frame.x), y: Math.round(l.box.y - frame.y), width: Math.round(l.box.w), height: Math.round(l.box.h) },
  };
}

/**
 * The marks on the frames `frameIds` (a selection's frame, or the visible screens with nothing selected), in drawing
 * order (the scene's canvas order, back to front), at most MAX_MARKS.
 */
export function promptMarks(scene: Scene, frames: readonly Frame[], frameIds: readonly string[]): DrawnMark[] {
  if (!frameIds.length) return [];
  const out: DrawnMark[] = [];
  for (const id of scene.children[""] ?? []) {
    if (out.length >= MAX_MARKS) break;
    const l = scene.layers[id];
    if (!l || l.hidden || l.parent || l.kind === "frame") continue;
    const f = frameOf(l, frames);
    if (!f || !frameIds.includes(f.id)) continue;
    const m = markOf(l, f, out.length + 1);
    if (m) out.push(m);
  }
  return out;
}

/** The frames a prompt's marks come from: its own frame when that is live, else (nothing selected) every live screen. */
export function markFrames(frameId: string | null, frames: readonly Frame[]): string[] {
  if (frameId) {
    const f = frames.find((x) => x.id === frameId);
    return f && isLiveFrame(f) ? [f.id] : [];
  }
  return frames.filter(isLiveFrame).map((f) => f.id);
}
