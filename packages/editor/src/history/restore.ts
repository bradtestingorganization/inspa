/**
 * History Restore plan model (V3-10 T-HI-04): restoring to turn N never deletes or mutates earlier turns; it reverts
 * all currently active steps newer than turn N into a single new Restore turn and lets Undo restore revert that
 * Restore step right back.
 */
import { quoteTitle, type HistoryEntry } from "./turns.js";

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

/** What ⌘Z in History takes back (V3-10 Keys: "Undo the last turn (adds an Undo turn), same as the toast's Undo"). */
export interface UndoTurnPlan {
  entryId: number;
  title: string;
  /** The turn's steps that are still in the files (<= `cur`), newest first. */
  steps: number[];
}

/**
 * ⌘Z with History open: the newest turn whose changes are still in the files, reverted as one new step. It never moves
 * the session back (that would rewrite where "now" is). A running turn, or one already undone, is skipped.
 */
export function undoLastTurnPlan(entries: readonly HistoryEntry[], cur: number): UndoTurnPlan | null {
  const taken = revertedSteps(
    entries.flatMap((e) => e.steps),
    cur,
  );
  for (const e of entries) {
    // An Undo or Restore turn is taken back by its toast's Undo; ⌘Z walks back past it to the turn before.
    if (e.pending || e.undone || e.kind === "revert") continue;
    const steps = e.steps
      .filter((s) => s.n <= cur && !taken.has(s.n))
      .map((s) => s.n)
      .sort((a, b) => b - a);
    if (steps.length) return { entryId: e.id, title: entryTitle(e), steps };
  }
  return null;
}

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

/** The toast: the turn's first line, as the card shows it. */
export function undoTurnLabel(plan: Pick<UndoTurnPlan, "title">): string {
  return `Undid "${quoteTitle(plan.title)}"`;
}

/**
 * The toast for a revert that just landed (Restore to here, ⌘Z, the banner's Restore): the new revert card's own line
 * (`revertLine`), so the toast and the card read the same words. Null when `n` isn't a revert card yet.
 */
export function landedRevertLine(entries: readonly Pick<HistoryEntry, "id" | "kind" | "line">[], n: number): string | null {
  const e = entries.find((x) => x.id === n);
  return e && e.kind === "revert" && e.line ? e.line : null;
}

/**
 * The button on that toast, by how many turns the revert took back. A restore that undid several toasts
 * `Restored to "…" · Undid 2 turns` and offers Undo restore (V3-10 Kinds, state 5); one undone turn toasts `Undid "…"`
 * and offers plain Undo, as ⌘Z does (V3-10 Rules: Undo and Restore each add a turn and show a toast with Undo).
 */
export function revertToastAction(undoneTurns: number): "Undo" | "Undo restore" {
  return undoneTurns > 1 ? "Undo restore" : "Undo";
}
