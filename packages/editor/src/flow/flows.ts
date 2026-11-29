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
}

/** A note's default width, in canvas px. */
export const NOTE_W = 240;

/** A new note at canvas point `at`: anchored to the topmost frame under it (last in `frames`), else free. */
export function addNote(id: string, at: { x: number; y: number }, frames: readonly (Box & { id: string })[], text = ""): CanvasNote {
  const under = [...frames].reverse().find((f) => at.x >= f.x && at.x <= f.x + f.w && at.y >= f.y && at.y <= f.y + f.h);
  const note: CanvasNote = { id, text, x: at.x, y: at.y, w: NOTE_W };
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
