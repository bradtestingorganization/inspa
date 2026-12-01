/**
 * Flows (master doc › E05 Flow, FR-14) and canvas notes (FR-16), testable without a DOM. A flow is a named path
 * through screens, stored in `inspa/canvas.json` and shared with the team; a note is a sticky in the shared doc, never
 * in the code, anchored to the frame it was dropped on so it moves with it.
 */
import type { Box } from "../doc.js";

export interface Flow {
  id: string;
  name: string;
  /** Frame ids, in the order a person walks them. */
  steps: string[];
}

/** Other frames dim to this while a flow is picked. */
export const FLOW_DIM = 0.3;

/** A new flow from frames selected in order (a frame twice counts once, at its first place). */
export function newFlow(id: string, name: string, selected: readonly string[]): Flow {
  return { id, name: name.trim() || "New flow", steps: [...new Set(selected)] };
}

/**
 * Each flow's consecutive steps as links, flows in their order: what "flow order" walks first (the Screens panel's
 * order, PN-3, and Arrange by flow, FR-15), before the links found in the code. They are never drawn: a flow orders
 * screens but has no connector of its own (FR-12).
 */
export function flowLinks(flows: readonly Flow[]): { from: string; to: string }[] {
  return flows.flatMap((f) => f.steps.slice(1).map((to, i) => ({ from: f.steps[i]!, to })));
}

/** `flow` without its first step on `frameId` (the screen itself is untouched); the same flow when it has no such step. */
export function withoutStep(flow: Flow, frameId: string): Flow {
  const i = flow.steps.indexOf(frameId);
  return i < 0 ? flow : { ...flow, steps: flow.steps.filter((_, j) => j !== i) };
}

/** The ink step numbers of a picked flow, by frame id (1-based). */
export function stepNumbers(flow: Flow | null): Map<string, number> {
  return new Map((flow?.steps ?? []).map((id, i) => [id, i + 1]));
}

/** A frame's opacity while `flow` is picked: full for its steps, 30% for the rest, full when no flow is picked. */
export function frameOpacity(frameId: string, flow: Flow | null): number {
  return !flow || flow.steps.includes(frameId) ? 1 : FLOW_DIM;
}

/** The Screens list narrowed to a picked flow, in step order; the whole list when none is picked. */
export function screensFor<F extends { id: string }>(frames: readonly F[], flow: Flow | null): F[] {
  if (!flow) return [...frames];
  const byId = new Map(frames.map((f) => [f.id, f]));
  return flow.steps.map((id) => byId.get(id)).filter((f): f is F => !!f);
}

/** Play: the step after → or before ←, held at the ends. */
export function playStep(flow: Flow, at: number, key: "ArrowRight" | "ArrowLeft"): number {
  const n = flow.steps.length;
  if (!n) return 0;
  return Math.min(n - 1, Math.max(0, at + (key === "ArrowRight" ? 1 : -1)));
}

/** Records Interact-mode navigation into a flow: each screen arrived at becomes a step, a back-and-forth repeat is kept once. */
export function recordStep(steps: readonly string[], frameId: string): string[] {
  return steps[steps.length - 1] === frameId ? [...steps] : [...steps, frameId];
}

/**
 * Reads the `flows` of `inspa/canvas.json` (`@inspa/protocol`'s WorkspaceFlow: `{ id, name, screens }`), dropping
 * anything malformed and steps for frames that no longer exist.
 */
export function readFlows(json: unknown, frameIds?: ReadonlySet<string>): Flow[] {
  const raw = (json as { flows?: unknown } | null)?.flows;
  if (!Array.isArray(raw)) return [];
  const out: Flow[] = [];
  for (const f of raw) {
    if (!f || typeof f.id !== "string" || typeof f.name !== "string" || !Array.isArray(f.screens)) continue;
    const steps = (f.screens as unknown[]).filter((s): s is string => typeof s === "string" && (!frameIds || frameIds.has(s)));
    out.push({ id: f.id, name: f.name, steps });
  }
  return out;
}

/** A flow as `inspa/canvas.json` stores it (WorkspaceFlow). */
export const writeFlow = (f: Flow): { id: string; name: string; screens: string[] } => ({ id: f.id, name: f.name, screens: [...f.steps] });

/** A canvas note. With an anchor it sits at (dx, dy) from that frame's top-left and moves with it; without, at (x, y). */
export interface CanvasNote {
  id: string;
  text: string;
  x: number;
  y: number;
  w: number;
  anchor?: { frame: string; dx: number; dy: number };
  /**
   * An image note (E12 SF-8: an image dropped on empty canvas): the picture's address and its height at width `w`. It
   * draws the picture instead of the text field; `text` stays its caption (empty for now).
   */
  image?: { src: string; h: number };
}

/** A note's default width, in canvas px. */
export const NOTE_W = 240;
/** The height a note is stored with (the layout keeps only boxes with a height); it is drawn as tall as its text. */
export const NOTE_H = 120;

/** The topmost frame (last in `frames`) whose box holds canvas point `at`. */
export function frameUnder<F extends Box & { id: string }>(at: { x: number; y: number }, frames: readonly F[]): F | undefined {
  for (let i = frames.length - 1; i >= 0; i--) {
    const f = frames[i]!;
    if (at.x >= f.x && at.x <= f.x + f.w && at.y >= f.y && at.y <= f.y + f.h) return f;
  }
  return undefined;
}

/**
 * A stored note (the layout keeps its corner, not its anchor) as the canvas draws it: anchored to the topmost frame
 * its top-left corner is on, the same rule `addNote` uses, so a reload finds the anchor it was made with.
 */
export function anchoredNote(stored: { id: string; text: string; x: number; y: number; w?: number }, frames: readonly (Box & { id: string })[]): CanvasNote {
  return addNote(stored.id, { x: stored.x, y: stored.y }, frames, stored.text, stored.w);
}

/** A new note at canvas point `at`: anchored to the topmost frame under it (last in `frames`), else free. */
export function addNote(id: string, at: { x: number; y: number }, frames: readonly (Box & { id: string })[], text = "", w = NOTE_W): CanvasNote {
  const under = frameUnder(at, frames);
  const note: CanvasNote = { id, text, x: at.x, y: at.y, w };
  if (under) note.anchor = { frame: under.id, dx: at.x - under.x, dy: at.y - under.y };
  return note;
}

/** Where a note is drawn: its frame's corner plus the offset, or where it was left if the frame is gone or it is free. */
export function notePosition(note: CanvasNote, frames: readonly (Box & { id: string })[]): { x: number; y: number } {
  const f = note.anchor && frames.find((fr) => fr.id === note.anchor?.frame);
  return f && note.anchor ? { x: f.x + note.anchor.dx, y: f.y + note.anchor.dy } : { x: note.x, y: note.y };
}

/** Turn into a comment: it pins to the frame under the note at that point; the note goes. */
export function noteToComment(note: CanvasNote, frames: readonly (Box & { id: string })[]): { body: string; frame: string | null; x: number; y: number } {
  const p = notePosition(note, frames);
  return { body: note.text, frame: note.anchor?.frame ?? null, ...p };
}

/** Turn into a prompt: its text goes to the composer. */
export const noteToPrompt = (note: CanvasNote): string => note.text.trim();
