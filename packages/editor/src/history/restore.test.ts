// V3-10 T-HI-04: Restore to turn N adds one Restore turn that lists the turns it undid; Undo restore adds
// another; no turn is ever removed or edited.
import { describe, expect, it } from "vitest";
import type { Step } from "../session.js";
import { entriesOf, type HistoryEntry } from "./turns.js";
import { landedRevertLine, restoreLabel, restorePlan, revertedSteps, revertToastAction, undoLastTurnPlan, undoRestorePlan, undoTurnLabel } from "./restore.js";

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

  it("a second ⌘Z walks back to the turn before, past the Undo turn and what it took back", () => {
    const undo1: HistoryEntry = {
      id: 5,
      kind: "revert",
      steps: [{ n: 5, kind: "revert", label: 'Undid "Sort overdue first"', reverts: [4, 3] }],
      who: "You",
      mine: true,
      line: 'Undid "Sort overdue first"',
      undone: false,
    };
    const entries: HistoryEntry[] = [undo1, turn(4, "Sort overdue first", [3, 4]), turn(2, "Overdue rows louder", [1, 2])];
    expect(undoLastTurnPlan(entries, 5)).toEqual({ entryId: 2, title: "Overdue rows louder", steps: [2, 1] });
    // The toast's Undo took the Undo turn back (step 6 reverts 5): turn 4 is in the files again, so ⌘Z takes it.
    const redo: HistoryEntry = { ...undo1, id: 6, steps: [{ n: 6, kind: "revert", label: "Undid", reverts: [5] }] };
    expect(undoLastTurnPlan([redo, ...entries], 6)?.entryId).toBe(4);
  });

  it("reads reverts as core does: a revert taken back by a later one no longer counts", () => {
    const steps = [{ n: 1 }, { n: 2 }, { n: 3, reverts: [2] }, { n: 4, reverts: [3] }];
    expect([...revertedSteps(steps, 4)]).toEqual([3]);
    expect([...revertedSteps(steps, 3)]).toEqual([2]);
  });

  it("names the turn in the toast", () => {
    expect(undoTurnLabel({ title: "Sort overdue first" })).toBe('Undid "Sort overdue first"');
    expect(undoTurnLabel({ title: "Turn two change\n- font-weight: 700" })).toBe('Undid "Turn two change"');
  });
});

describe("V3-10: the restore and ⌘Z toasts read the new revert card's line", () => {
  const p = (n: number, runId: string, prompt: string): Step => ({ n, label: `${prompt} - font-weight: 700`, kind: "prompt", prompt, runId });
  const undid = (n: number, reverts: number[]): Step => ({ n, label: `Undid changes ${reverts.join(", ")}`, kind: "revert" });
  const steps = [p(1, "r1", "Denser table"), p(2, "r2", "Overdue louder"), p(3, "r3", "Sort overdue first"), p(4, "r3", "Sort overdue first")];

  it("a restore toasts the card's words, with the turn it went back to and the counts", () => {
    const entries = entriesOf([...steps, undid(5, [2, 3, 4])], 5);
    expect(landedRevertLine(entries, 5)).toBe('Restored to "Denser table" · Undid 2 turns · 3 changes');
  });

  it("⌘Z on a whole turn reads like undoTurnLabel; part of a turn says so, never a step number or raw CSS", () => {
    const whole = entriesOf([...steps, undid(5, [3, 4])], 5);
    expect(landedRevertLine(whole, 5)).toBe(undoTurnLabel({ title: "Sort overdue first" }));
    const part = landedRevertLine(entriesOf([...steps, undid(5, [4])], 5), 5);
    expect(part).toBe('Undid a change in "Sort overdue first"');
    expect(part).not.toMatch(/change \d|font-weight/);
  });

  it("Undo restore toasts the undo of the restore", () => {
    const entries = entriesOf([...steps, undid(5, [2, 3, 4]), undid(6, [5])], 6);
    expect(landedRevertLine(entries, 6)).toBe('Undid the restore to "Denser table"');
  });

  it("a multi-line prompt is quoted by its first line, on the card and the toast alike", () => {
    const multi = [p(1, "r1", "Turn one"), p(2, "r2", "Turn two change\n- font-weight: 700"), undid(3, [2])];
    const entries = entriesOf(multi, 3);
    expect(landedRevertLine(entries, 3)).toBe('Undid "Turn two change"');
    expect(landedRevertLine(entries, 3)).toBe(undoTurnLabel({ title: "Turn two change\n- font-weight: 700" }));
    const restore = entriesOf([p(1, "r1", "Start\nwith detail"), p(2, "r2", "A"), p(3, "r3", "B"), undid(4, [2, 3])], 4);
    expect(landedRevertLine(restore, 4)).toBe('Restored to "Start" · Undid 2 turns · 2 changes');
  });

  it("the toast's button says Undo restore only when the restore undid several turns, else plain Undo", () => {
    // Restore to the turn just before the newest takes back one turn: the toast reads 'Undid "…"', so the button is Undo.
    const one = restorePlan(entriesOf(steps.slice(0, 3), 3), 2, 3)!;
    expect(one.undoneCount).toBe(1);
    expect(revertToastAction(one.undoneCount)).toBe("Undo");
    const several = restorePlan(entriesOf(steps, 4), 1, 4)!;
    expect(several.undoneCount).toBe(2);
    expect(revertToastAction(several.undoneCount)).toBe("Undo restore");
  });

  it("is null until the new step is a revert card", () => {
    expect(landedRevertLine(entriesOf(steps, 4), 4)).toBeNull();
    expect(landedRevertLine(entriesOf(steps, 4), 9)).toBeNull();
  });
});
