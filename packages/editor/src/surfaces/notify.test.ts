import { describe, expect, it } from "vitest";
import type { Run } from "../runs/store.js";
import { inBackground, prNote, runNotes } from "./notify.js";

describe("prNote (SF-9: a PR opens)", () => {
  const sent = { text: "Sent 3 changes", url: "https://example.test/pulls/7" };
  it("says a pull request opened only with I ship code on", () => {
    expect(prNote(sent, "pr", true)).toEqual({ title: "Pull request opened", body: "Sent 3 changes", tag: "inspa-pr-https://example.test/pulls/7" });
    // No git words for everyone else (Decisions 29 Nov): no note at all.
    expect(prNote(sent, "pr", false)).toBeNull();
  });
  it("says nothing when no pull request opened (a zip, or no link back)", () => {
    expect(prNote(sent, "zip", true)).toBeNull();
    expect(prNote({ text: "Saved the steps to follow" }, "pr", true)).toBeNull();
    // A compare page: one more click opens the request, so none is open yet.
    expect(prNote({ text: "Sent to dev: one more click opens the request", url: "https://example.test/o/r/compare/main...inspa/x" }, "pr", true)).toBeNull();
  });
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
