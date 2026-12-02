/**
 * History Restore plan model (V3-10 T-HI-04): restoring to turn N never deletes or mutates earlier turns; it reverts
 * all currently active steps newer than turn N into a single new Restore turn and lets Undo restore revert that
 * Restore step right back.
 */
import type { HistoryEntry } from "./turns.js";

export interface RestorePlan {
  targetId: number;
  targetTitle: string;
  /** Step numbers newer than `target` that are currently active (<= `cur`), newest first. */
  stepsToRevert: number[];
  undoneTurns: string[];
  undoneCount: number;
  changeCount: number;
}

function entryTitle(e: HistoryEntry): string {
  return e.prompt ?? e.line;
}

export function restorePlan(entries: readonly HistoryEntry[], targetId: number, cur: number): RestorePlan | null {
  const target = entries.find((e) => e.id === targetId);
  if (!target || target.pending) return null;
  const targetMax = target.steps.length ? Math.max(...target.steps.map((s) => s.n)) : target.id;
  const toUndo = entries.filter((e) => !e.pending && !e.undone && e.steps.some((s) => s.n > targetMax && s.n <= cur));
  const stepsToRevert = toUndo.flatMap((e) => e.steps.filter((s) => s.n > targetMax && s.n <= cur).map((s) => s.n)).sort((a, b) => b - a);
  if (!stepsToRevert.length) return null;
  return {
    targetId,
    targetTitle: entryTitle(target),
    stepsToRevert,
    undoneTurns: toUndo.map(entryTitle),
    undoneCount: toUndo.length,
    changeCount: stepsToRevert.length,
  };
}

export function restoreLabel(plan: Pick<RestorePlan, "targetTitle">): string {
  return `Restored to "${plan.targetTitle}"`;
}

export function undoRestorePlan(restoreTurn: Pick<HistoryEntry, "steps">, cur: number): number[] | null {
  const active = restoreTurn.steps.filter((s) => s.n <= cur).map((s) => s.n);
  return active.length ? active : null;
}
