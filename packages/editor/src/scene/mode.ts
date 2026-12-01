/**
 * The canvas's mode machine (E16): select, draw (a tool, one-shot or locked), comment, and interact (the overlay's own).
 * Pure, so the whole table tests without a DOM. `view.ts` applies these through its setters; nothing else changes the
 * mode.
 *
 * - There is no Move tool: select mode owns the scene's layers (pick, drag, delete), so a finished one-shot tool goes
 *   back to select with the layer it made selected. Pencil is sticky; any tool can be locked (double-click it, hold ⇧ when
 *   the gesture ends, or Q).
 * - Esc is a ladder (`escStep`): the first thing in the list that applies is the one Esc does.
 */
import type { DrawTool } from "../view.js";

export type Mode = "select" | "draw" | "comment" | "interact";

/** The part of the view store the mode lives in. */
export interface ModeState {
  draw: DrawTool | null;
  /** The tool stays after a gesture (Pencil by default, any tool by a double-click, ⇧ or Q). */
  drawLocked: boolean;
  commenting: boolean;
}

export const INITIAL_MODE: ModeState = { draw: null, drawLocked: false, commenting: false };

export const modeOf = (s: ModeState, interact = false): Mode => (s.draw !== null ? "draw" : s.commenting ? "comment" : interact ? "interact" : "select");

/** Tools that stay in hand after a stroke without being locked. */
export const STICKY_TOOLS: ReadonlySet<DrawTool> = new Set(["pencil"]);

/** Enter draw mode with `tool` (comment mode ends); Pencil is sticky, `locked` keeps any other. */
export function enterDraw(s: ModeState, tool: DrawTool, locked = false): ModeState {
  return { ...s, draw: tool, drawLocked: locked || STICKY_TOOLS.has(tool), commenting: false };
}

/** A gesture made its layer: a one-shot tool is done (back to select), a locked or sticky one stays. */
export function endGesture(s: ModeState, keep = false): ModeState {
  return s.draw !== null && !s.drawLocked && !keep ? { ...s, draw: null } : s;
}

/** Leave draw mode whatever the tool (V, Esc at the end of the ladder, the strip's Draw key). */
export function leaveDraw(s: ModeState): ModeState {
  return s.draw === null && !s.drawLocked ? s : { ...s, draw: null, drawLocked: false };
}

/** Q: lock the tool in hand, or let it go (a sticky tool lets go to one-shot only by leaving). */
export function toggleLock(s: ModeState): ModeState {
  return s.draw === null ? s : { ...s, drawLocked: !s.drawLocked };
}

export function enterComment(s: ModeState): ModeState {
  return { ...s, commenting: true, draw: null, drawLocked: false };
}

/** What Esc does now: the first rung of the ladder that applies. */
export type EscStep = "menu" | "text-edit" | "gesture" | "drop-lock" | "end-tool" | "up-scope" | "clear-selection" | "leave-mode" | "none";

export interface EscContext {
  menuOpen?: boolean;
  textEditing?: boolean;
  /** A drag in progress (a stroke, a move). */
  gesture?: boolean;
  /** The layer entered by a double-click (Esc goes up to its parent's scope). */
  scope?: string | null;
  selection?: number;
  commentBoxOpen?: boolean;
}

/** menu / text edit > end the gesture > drop the lock > a one-shot tool to select > up one scope > clear the selection > leave the mode. */
export function escStep(s: ModeState, c: EscContext = {}): EscStep {
  if (c.menuOpen) return "menu";
  if (c.textEditing) return "text-edit";
  if (c.gesture) return "gesture";
  if (s.draw !== null && s.drawLocked) return "drop-lock";
  if (s.draw !== null) return "end-tool";
  if (c.scope) return "up-scope";
  if ((c.selection ?? 0) > 0) return "clear-selection";
  if (s.commenting) return "leave-mode";
  return "none";
}

/** Who a press on the canvas goes to, first match wins: the chrome, the draw tool in hand, a scene layer, an element of an app frame, then the frame. */
export type PressTarget = "chrome" | "tool" | "layer" | "element" | "frame" | "canvas";
export function pressTarget(h: { chrome: boolean; tool: boolean; layer: boolean; element: boolean; frame: boolean }): PressTarget {
  return h.chrome ? "chrome" : h.tool ? "tool" : h.layer ? "layer" : h.element ? "element" : h.frame ? "frame" : "canvas";
}

/** What is picked on the canvas, by kind: the one typed view of the selection the view store keeps in its slices. */
export type Selection = { kind: "none"; ids: readonly [] } | { kind: "frames" | "layers" | "notes" | "connector" | "mixed"; ids: readonly string[] };

export function selectionOf(s: {
  selection: readonly string[];
  selectedNotes: readonly string[];
  selectedConnector: string | null;
  drawSelection: readonly { id: string }[];
}): Selection {
  const layers = s.drawSelection.map((r) => r.id);
  if (s.selection.length && layers.length) return { kind: "mixed", ids: [...s.selection, ...layers] };
  if (layers.length) return { kind: "layers", ids: layers };
  if (s.selection.length) return { kind: "frames", ids: s.selection };
  if (s.selectedNotes.length) return { kind: "notes", ids: s.selectedNotes };
  if (s.selectedConnector) return { kind: "connector", ids: [s.selectedConnector] };
  return { kind: "none", ids: [] };
}
