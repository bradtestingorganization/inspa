/**
 * The canvas menu's drawing verbs (master doc › E03 SH-1 "Right-click: paste, add a draft or a note"; E16 Draw
 * anywhere): Add a draft puts a drawn frame where the menu opened, Paste puts the clipboard's text there as a text
 * layer. Both write the canvas's one scene (`canvasScene`) as one undo step, the same as drawing them by hand (F, T).
 */
import type { Layer, Scene, SceneOp } from "@inspa/protocol";
import { CANVAS_ORIGIN, canvasScene } from "./canvasScene.js";
import { createFor, frameAt, absOrigin, newLayerId, type Pt } from "./draw.js";
import { applyOp, readScene } from "./yscene.js";

/** The ops of adding a draft frame with its top-left at `at`: the click size of the Frame tool, top level. */
export function draftOps(at: Pt, id = newLayerId()): SceneOp[] {
  const p = { x: Math.round(at.x), y: Math.round(at.y) };
  const op = createFor("frame", p, p, null, { x: 0, y: 0 }, id);
  if (op.op !== "create") return [];
  return [{ ...op, layer: { ...op.layer, name: "Draft" } as Layer }];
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

/** Adds a draft frame at `at` (canvas px) to the canvas scene. */
export function addDraftAt(at: Pt): Layer | null {
  return apply(draftOps(at));
}

/** Pastes `text` at `at` (canvas px) into the canvas scene as a text layer. */
export function pasteTextAt(text: string, at: Pt): Layer | null {
  return apply(pasteOps(readScene(canvasScene().doc), text, at));
}
