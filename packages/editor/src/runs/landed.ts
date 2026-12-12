/**
 * RN-9 the landed wash (#610, master doc › Canvas screens › E11 Runs): when a run lands, exactly what it changed washes
 * blue and settles over 600 ms, once per landing. These are the pure reads: which runs just landed, and which elements
 * on the canvas are theirs.
 *
 * What a run changed is the element it was sent on (its `src`, the selection's `data-inspa-src`). The canvas knows
 * that element's box only while it is in the overlay's selection (the overlay keeps the selection's boxes, and finds
 * them again after the hot update the landing brings), so the wash is drawn on the selected elements written at the
 * run's source. A run sent on something no longer selected washes nothing rather than a guessed box. When the engine's
 * run events say which elements a step changed (#443), they replace `src` here.
 */
import type { ElementRef } from "../overlay/selection.js";
import type { Run } from "./store.js";

/** The runs that landed between two snapshots of the store: one wash each, never again for the same landing. */
export function newlyLanded(runs: readonly Run[], prev: readonly Run[]): Run[] {
  const before = new Map(prev.map((r) => [r.id, r]));
  return runs.filter((r) => {
    if (r.state !== "landed") return false;
    const p = before.get(r.id);
    return !p || p.state !== "landed" || p.endedAt !== r.endedAt;
  });
}

/** A source location without its column or line, for matching a relative `src` against the frame's (maybe absolute) one. */
function sameSource(a: string, b: string): boolean {
  if (a === b) return true;
  return a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

/** The elements a landed run washes: the selected ones written at its source. */
export function washTargets(run: Pick<Run, "src">, selection: readonly ElementRef[]): ElementRef[] {
  const src = run.src;
  if (!src) return [];
  return selection.filter((e) => sameSource(e.src, src));
}

/** How long a wash stays: --dur-settle (600 ms), also under reduced motion, where it is still and then goes. */
export const WASH_MS = 600;

/** The runs that ended (landed or stopped) between two snapshots: each gets its landed or stopped line once. */
export function newlyEnded(runs: readonly Run[], prev: readonly Run[]): Run[] {
  const before = new Map(prev.map((r) => [r.id, r]));
  return runs.filter((r) => {
    if (r.state !== "landed" && r.state !== "stopped") return false;
    const p = before.get(r.id);
    return !!p && (p.state !== r.state || p.endedAt !== r.endedAt);
  });
}

/** V3-09 MO-RN-12: a landed (or stopped) line says so for 4 s, then leaves. */
export const LINE_MS = 4000;

export interface LineClock {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (t: unknown) => void;
}

const REAL_CLOCK: LineClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

export interface LineLife {
  /** A line ended: its 4 s start. Starting one already showing starts it over. */
  start: (id: string) => void;
  /** Hover or focus on the line: its time stops where it is. */
  pause: (id: string) => void;
  resume: (id: string) => void;
  /** It leaves now (See changes). */
  leave: (id: string) => void;
  /** The ended lines still showing, oldest first. */
  showing: () => string[];
  /** Clears every timer (unmount). */
  dispose: () => void;
}

/**
 * The ended lines' 4 s (V3-09 MO-RN-11..13), as the toasts' timers (surfaces/toasts.ts): each pauses on hover or
 * focus and resumes with the time it had left. `onLeave` is told once per line, when it goes.
 */
export function createLineLife(clock: LineClock = REAL_CLOCK, onLeave: (id: string) => void = () => {}): LineLife {
  const left = new Map<string, { ms: number; started: number | null; timer: unknown }>();
  const arm = (id: string) => {
    const l = left.get(id);
    if (!l || l.started !== null) return;
    l.started = clock.now();
    l.timer = clock.setTimeout(() => leave(id), l.ms);
  };
  const leave = (id: string) => {
    const l = left.get(id);
    if (!l) return;
    if (l.started !== null) clock.clearTimeout(l.timer);
    left.delete(id);
    onLeave(id);
  };
  return {
    start(id) {
      const l = left.get(id);
      if (l && l.started !== null) clock.clearTimeout(l.timer);
      left.set(id, { ms: LINE_MS, started: null, timer: undefined });
      arm(id);
    },
    pause(id) {
      const l = left.get(id);
      if (!l || l.started === null) return;
      clock.clearTimeout(l.timer);
      l.ms = Math.max(0, l.ms - (clock.now() - l.started));
      l.started = null;
    },
    resume: arm,
    leave,
    showing: () => [...left.keys()],
    dispose() {
      for (const l of left.values()) if (l.started !== null) clock.clearTimeout(l.timer);
      left.clear();
    },
  };
}

/**
 * V3-09 C: whether a shown line has outlived its {@link LINE_MS} (a landed or stopped line held by hover or focus), so
 * the expanded deck says why it stays.
 */
export function keptPast(lines: readonly Pick<Run, "state" | "endedAt">[], now: number): boolean {
  return lines.some((r) => (r.state === "landed" || r.state === "stopped") && r.endedAt !== undefined && now - r.endedAt >= LINE_MS);
}
