import { describe, expect, it } from "vitest";
import type { Run } from "../runs/store.js";
import { inBackground, prNote, runNotes } from "./notify.js";

it("prNote says which pull request is ready, and nothing when none was opened", () => {
  const url = "https://github.com/acme/ledgerly/pull/48";
  expect(prNote(url)).toEqual({ title: "Pull request 48 is ready", body: "Create PR has its link", tag: `inspa-pr-${url}` });
  expect(prNote(null)).toBeNull();
  expect(prNote("https://github.com/acme/ledgerly/compare/main...inspa/x")).toBeNull();
});

const run = (id: string, over: Partial<Run> = {}): Run => ({ id, prompt: "Make the overdue rows louder", state: "running", by: "p1", at: 1, ...over });

describe("runNotes (SF-9)", () => {
  it("says a run landed once, and returns to it in History", () => {
    const prev = [run("a")];
    const next = [run("a", { state: "landed", endedAt: 5 })];
    expect(runNotes(next, prev)).toEqual([
      { title: "Make the overdue rows louder landed", body: "See changes", tag: "inspa-landed-a", to: { kind: "landed", runId: "a" } },
    ]);
    // The same landing read again says nothing.
    expect(runNotes(next, next)).toEqual([]);
  });

  it("says a run needs you when it starts to, with what it waits on, and not again while it still does", () => {
    const asking = run("b", { question: { id: "q", text: "Which red, danger or brand?" } });
    const notes = runNotes([asking], [run("b")]);
    expect(notes).toEqual([
      { title: "Make the overdue rows louder needs you", body: "Which red, danger or brand?", tag: "inspa-needs-b", to: { kind: "needs", runId: "b" } },
    ]);
    expect(runNotes([{ ...asking, activity: "still waiting" }], [asking])).toEqual([]);
    expect(runNotes([run("c", { state: "conflict" })], [run("c")])[0]?.body).toBe("Two changes clashed on one element");
  });

  it("says nothing for an ordinary step, a failure or a stop", () => {
    expect(runNotes([run("a", { activity: "Editing" })], [run("a")])).toEqual([]);
    expect(runNotes([run("a", { state: "failed" })], [run("a")])).toEqual([]);
    expect(runNotes([run("a", { state: "stopped" })], [run("a")])).toEqual([]);
  });

  it("has no git words", () => {
    const notes = runNotes([run("a", { state: "landed", endedAt: 2 }), run("b", { plan: { steps: [] } as unknown as Run["plan"] })], [run("a"), run("b")]);
    for (const n of notes) expect(`${n.title} ${n.body}`).not.toMatch(/\b(commit|branch|PR|pull|push|main|merge)\b/i);
  });
});

describe("inBackground", () => {
  it("is true when the window is hidden or another app has the focus", () => {
    expect(inBackground({ hidden: true, hasFocus: () => true })).toBe(true);
    expect(inBackground({ hidden: false, hasFocus: () => false })).toBe(true);
    expect(inBackground({ hidden: false, hasFocus: () => true })).toBe(false);
  });
});
