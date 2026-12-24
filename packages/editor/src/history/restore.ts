import { stepsTaken } from "@inspa/protocol";
import type { Step } from "../session.js";
import type { HistoryEntry } from "./turns.js";

/**
 * The steps a revert in the files has taken back (#879 `reverts`), as core reads them: a revert step that a later
 * revert took back no longer counts. Steps after `cur` (undone) count for nothing.
 */
export function revertedSteps(steps: readonly Pick<HistoryEntry["steps"][number], "n" | "reverts">[], cur: number): Set<number> {
  const out = new Set<number>();
  for (const s of [...steps].filter((x) => x.n <= cur).sort((a, b) => b.n - a.n)) {
    if (out.has(s.n)) continue;
    for (const r of s.reverts ?? []) if (r < s.n) out.add(r);
  }
  return out;
}

/** Whether step `n`'s change is out of the files: undone, or taken back by a later step. */
export const isUndone = (steps: readonly Pick<Step, "n" | "back" | "reverts">[], cur: number, n: number): boolean =>
  steps.some((s) => s.n === n) && (!stepsTaken(steps, cur).includes(n) || revertedSteps(steps, cur).has(n));
