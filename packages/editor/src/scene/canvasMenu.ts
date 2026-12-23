/**
 * The canvas menu's drawing verbs (master doc › E03 SH-1 "Right-click: paste, add a draft or a note"; E16 Draw
 * anywhere): Add a draft puts a drawn frame where the menu opened, Paste puts the clipboard's text there as a text
 * layer. Both write the canvas's one scene (`canvasScene`) as one undo step, the same as drawing them by hand (F, T).
 */
import type { Layer, Scene, SceneOp } from "@inspa/protocol";
import { CANVAS_ORIGIN, canvasScene } from "./canvasScene.js";
import { createFor, frameAt, absOrigin, newLayerId, type Pt } from "./draw.js";
import { applyOp, readScene } from "./yscene.js";

/** A draft's size: a screen's size chip (its frame's width and height). */
export interface DraftSize {
  w: number;
  h: number;
}

/** A new draft's size when no screen is focused or selected: the desktop size chip. */
export const DRAFT_SIZE: DraftSize = { w: 1280, h: 800 };

/** Room between a new draft and what is already on the canvas. */
export const DRAFT_GAP = 80;

/**
 * The ops of adding a draft frame with its top-left at `at`, top level: `size` when given (a screen's size chip, #1932),
 * else the click size of the Frame tool.
 */
export function draftOps(at: Pt, id = newLayerId(), size?: DraftSize): SceneOp[] {
  const p = { x: Math.round(at.x), y: Math.round(at.y) };
  const op = createFor("frame", p, p, null, { x: 0, y: 0 }, id);
  if (op.op !== "create") return [];
  const box = size ? { ...op.layer.box, w: Math.max(1, Math.round(size.w)), h: Math.max(1, Math.round(size.h)) } : op.layer.box;
  return [{ ...op, layer: { ...op.layer, name: "Draft", box } as Layer }];
}

type Box = { x: number; y: number; w: number; h: number };

/**
 * The size a new draft takes (#1932, PF-Explore › P0-7): the focused screen's size chip, else the selected one's (the
 * first of `ids` that is a frame on the canvas), else {@link DRAFT_SIZE}.
 */
export function draftSize(frames: readonly (Box & { id: string })[], ids: readonly (string | null | undefined)[]): DraftSize {
  for (const id of ids) {
    const f = id ? frames.find((x) => x.id === id) : undefined;
    if (f && f.w > 0 && f.h > 0) return { w: Math.round(f.w), h: Math.round(f.h) };
  }
  return DRAFT_SIZE;
}

/**
 * Where a new draft goes beside the screens (#1932): right of every frame and every top-level drawn layer, {@link DRAFT_GAP}
 * apart, level with the topmost frame; at the origin on an empty canvas. So it is never under another.
 */
export function draftBeside(frames: readonly Box[], layers: readonly Box[]): Pt {
  const all = [...frames, ...layers];
  if (!all.length) return { x: 0, y: 0 };
  const right = Math.max(...all.map((b) => b.x + b.w));
  const top = frames.length ? Math.min(...frames.map((f) => f.y)) : Math.min(...layers.map((l) => l.y));
  return { x: Math.round(right + DRAFT_GAP), y: Math.round(top) };
}

/** The top-level drawn layers' boxes, in canvas px. */
export function topLevelBoxes(scene: Scene): Box[] {
  return Object.values(scene.layers)
    .filter((l) => l.parent === null)
    .map((l) => l.box);
}

/** Everything the camera counts as on the canvas: the pages and what is drawn beside them. */
export function withDrawings(frames: readonly Box[], scene: Scene = readScene(canvasScene().doc)): Box[] {
  return [...frames, ...topLevelBoxes(scene)];
}

/** Longest pasted text kept as one layer; past it the text is cut (a paste is a label, not a document). */
export const PASTE_MAX = 2000;

/**
 * The ops of pasting `text` at `at`: one text layer, inside the drawn frame under the point if there is one. Empty or
 * whitespace-only text makes nothing.
 */
export function pasteOps(scene: Scene, text: string, at: Pt, id = newLayerId()): SceneOp[] {
  const t = text.replace(/\r\n?/g, "\n").trim().slice(0, PASTE_MAX);
  if (!t) return [];
  const p = { x: Math.round(at.x), y: Math.round(at.y) };
  const parent = frameAt(scene, p);
  const op = createFor("text", p, p, parent, parent ? absOrigin(scene, parent) : { x: 0, y: 0 }, id);
  if (op.op !== "create" || op.layer.kind !== "text") return [];
  const lines = t.split("\n");
  const longest = Math.max(...lines.map((l) => l.length));
  const box = { ...op.layer.box, w: Math.max(op.layer.box.w, Math.min(480, Math.round(longest * 8 + 16))), h: Math.max(op.layer.box.h, lines.length * 20 + 8) };
  return [{ ...op, layer: { ...op.layer, text: t, box } }];
}

/** Applies `ops` to the canvas scene as one undo step; returns the layer made (null when nothing was). */
function apply(ops: SceneOp[]): Layer | null {
  const first = ops[0];
  if (!first || first.op !== "create") return null;
  const { doc } = canvasScene();
  doc.transact(() => ops.forEach((op) => applyOp(doc, op, CANVAS_ORIGIN)), CANVAS_ORIGIN);
  return readScene(doc).layers[first.layer.id] ?? null;
}

/** Adds a draft frame at `at` (canvas px) to the canvas scene, `size` big when given. */
export function addDraftAt(at: Pt, size?: DraftSize): Layer | null {
  return apply(draftOps(at, newLayerId(), size));
}

/**
 * The open canvas's "a blank draft beside the screens" (#1932): the canvas registers it while it can draw, and Home ›
 * Blank draft calls it, so a draft in an open project lands on this canvas instead of a new project.
 */
let beside: (() => Layer | null) | null = null;

/** Registers the canvas's draft adder; returns the unregister. */
export function registerDraftAdder(add: () => Layer | null): () => void {
  beside = add;
  return () => {
    if (beside === add) beside = null;
  };
}

/** Whether an open canvas can take a new draft now. */
export const canAddDraft = (): boolean => beside !== null;

/** Adds a blank draft beside the screens on the open canvas; null when no canvas can draw (a viewer, or none open). */
export function addDraftBeside(): Layer | null {
  return beside ? beside() : null;
}

/** Pastes `text` at `at` (canvas px) into the canvas scene as a text layer. */
export function pasteTextAt(text: string, at: Pt): Layer | null {
  return apply(pasteOps(readScene(canvasScene().doc), text, at));
}
