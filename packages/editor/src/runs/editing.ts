/**
 * The rainbow "being edited" ring (E11 RN-4, made louder): which things on the canvas a run is editing now, so the
 * ring, the frame header's spinner and the pill's spinner know where to draw. Pure; the drawing is Editing.tsx.
 *
 * A run on an element rings that element (the selected one written at its `src`). A run on a screen rings its frame
 * (the frames at the run's `route`). A project-level run (no element, no route) rings no frame: the pill alone shows it.
 * shortcut: the engine's leases (#556) and `changed` files don't name frames yet, so project-level runs aren't mapped to
 * the frames they touch; map `changed` to frames here once a frame knows its file.
 */
import { isLocked } from "../overlay/locks.js";
import type { ElementRef } from "../overlay/selection.js";
import type { Frame } from "../doc.js";
import { holdsNow } from "./hold-geometry.js";
import { washTargets } from "./landed.js";
import type { Run } from "./store.js";

/** How long the landed (green) or failed (red) pulse shows after a run ends. */
export const PULSE_MS = 900;

export type EditPhase = "working" | "landed" | "failed";

export interface EditTarget {
  key: string;
  run: Run;
  phase: EditPhase;
  /** The element ringed, or null for a whole frame. */
  el: ElementRef | null;
  frameId: string;
  /** The name for the screen reader: the element's, else the frame's. */
  name: string;
}

function phaseOf(run: Run, now: number): EditPhase | null {
  if (holdsNow(run)) return "working";
  const ended = run.endedAt !== undefined && now - run.endedAt < PULSE_MS;
  if (run.state === "landed" && ended) return "landed";
  if (run.state === "failed" && ended) return "failed";
  return null;
}

/** What each run is editing at `now`: element runs by selection, screen runs by route; locked elements never. */
export function editingTargets(
  runs: readonly Run[],
  selection: readonly ElementRef[],
  frames: readonly Frame[],
  now: number,
  locks: readonly string[] = [],
  keyOf?: (src: string) => string,
): EditTarget[] {
  return runs.flatMap((run): EditTarget[] => {
    const phase = phaseOf(run, now);
    if (!phase) return [];
    const els = (run.scope === "screen" ? [] : washTargets(run, selection)).filter((el) => !isLocked(locks, el.src, keyOf));
    if (els.length)
      return els.map((el) => ({ key: `${run.id}:${el.frameId}:${el.src}#${el.nth}`, run, phase, el, frameId: el.frameId, name: el.name }));
    if (!run.route) return [];
    return frames
      .filter((f) => !f.draft && f.route === run.route && !f.id.startsWith("option-"))
      .map((f) => ({ key: `${run.id}:${f.id}`, run, phase, el: null, frameId: f.id, name: f.name }));
  });
}

/** The ids of the frames something is working in now: their headers show the spinner. */
export function workingFrames(targets: readonly EditTarget[]): Set<string> {
  return new Set(targets.filter((t) => t.phase === "working").map((t) => t.frameId));
}

/** The polite announcement: "Claude is editing Invoices", or how it ended. */
export function editingSay(t: EditTarget): string {
  const who = t.run.agent ?? "Claude";
  if (t.phase === "working") return `${who} is editing ${t.name}`;
  return t.phase === "landed" ? `${who} finished editing ${t.name}` : `${who} couldn't finish editing ${t.name}`;
}
