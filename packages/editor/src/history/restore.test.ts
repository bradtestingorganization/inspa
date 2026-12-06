// V3-10 T-HI-04: Restore to turn N adds one Restore turn that lists the turns it undid; Undo restore adds
// another; no turn is ever removed or edited.
import { describe, expect, it } from "vitest";
import type { HistoryEntry } from "./turns.js";
import { restoreLabel, restorePlan, undoRestorePlan } from "./restore.js";

const turn = (id: number, title: string, stepNs: number[], undone = false): HistoryEntry => ({
  id,
  kind: "prompt",
  steps: stepNs.map((n) => ({ n, kind: "prompt", label: `Change ${n}`, prompt: title, at: n * 1000 })),
  who: "You",
  mine: true,
  prompt: title,
  line: title,
  undone,
});

describe("T-HI-04: restore plan & undo restore", () => {
  const entries: HistoryEntry[] = [
    turn(4, "Sort overdue first", [4]),
    turn(3, "Overdue rows louder", [2, 3]),
    turn(1, "Denser table, keep status as a pill", [1]),
  ];

  it("collects every active step after the target turn and lists undone turn titles without mutating history", () => {
    const plan = restorePlan(entries, 1, 4);
    expect(plan).toEqual({
      targetId: 1,
      targetTitle: "Denser table, keep status as a pill",
      stepsToRevert: [4, 3, 2],
      undoneTurns: ["Sort overdue first", "Overdue rows louder"],
      undoneCount: 2,
      changeCount: 3,
    });
    expect(restoreLabel(plan!)).toBe('Restored to "Denser table, keep status as a pill"');
    // Original list intact
    expect(entries.map((e) => e.id)).toEqual([4, 3, 1]);
  });

  it("returns null when restoring to the current newest active turn", () => {
    expect(restorePlan(entries, 4, 4)).toBeNull();
  });

  it("computes undo-restore step numbers from the restore turn", () => {
    const restoreTurn: HistoryEntry = {
      id: 5,
      kind: "revert",
      steps: [{ n: 5, kind: "revert", label: 'Restored to "Denser table, keep status as a pill"', at: 5000 }],
      who: "You",
      mine: true,
      line: 'Restored to "Denser table, keep status as a pill"',
      undone: false,
    };
    expect(undoRestorePlan(restoreTurn, 5)).toEqual([5]);
    expect(undoRestorePlan(restoreTurn, 4)).toBeNull();
  });
});
