// V3-10 T-HI-04: Restore to turn N adds one Restore turn that lists the turns it undid; Undo restore adds
// another; no turn is ever removed or edited.
import { describe, expect, it } from "vitest";
import type { HistoryEntry } from "./turns.js";
import { restoreLabel, restorePlan, undoLastTurnPlan, undoRestorePlan, undoTurnLabel } from "./restore.js";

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

// V3-10 Keys: ⌘Z in History undoes the last turn as a new Undo turn, never a rewind.
describe("⌘Z in History: undo the last turn", () => {
  it("takes the newest turn still in the files, all its steps, newest first", () => {
    const two: HistoryEntry[] = [turn(4, "Sort overdue first", [3, 4]), turn(2, "Overdue rows louder", [1, 2])];
    expect(undoLastTurnPlan(two, 4)).toEqual({ entryId: 4, title: "Sort overdue first", steps: [4, 3] });
  });

  it("skips a running turn and an undone one", () => {
    const pending: HistoryEntry = { ...turn(99, "Still running", []), pending: true };
    const list: HistoryEntry[] = [pending, turn(4, "Undone", [4], true), turn(2, "Overdue rows louder", [1, 2])];
    expect(undoLastTurnPlan(list, 4)?.entryId).toBe(2);
  });

  it("leaves out steps after where the files are, and has nothing to undo on an empty History", () => {
    expect(undoLastTurnPlan([turn(3, "Partly undone", [2, 3])], 2)?.steps).toEqual([2]);
    expect(undoLastTurnPlan([], 0)).toBeNull();
  });

  it("names the turn in the toast", () => {
    expect(undoTurnLabel({ title: "Sort overdue first" })).toBe('Undid "Sort overdue first"');
  });
});
