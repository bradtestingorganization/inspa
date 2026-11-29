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
