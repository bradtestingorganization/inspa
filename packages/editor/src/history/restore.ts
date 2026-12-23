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
