import { describe, expect, it } from "vitest";
import type { FrameStateFact } from "./facts.js";
import { chipLine, chipText, cycleState, fixtureStates, menuStates, orderedStates, simpleLabel, stateHint } from "./states.js";

const fx = (id: string, label: string): FrameStateFact => ({ id, label, kind: "fixture", count: 0 });
const pin = (id: string, label: string): FrameStateFact => ({ id, label, kind: "pinned", count: 0 });

describe("frame states (FR-3)", () => {
  it("lists fixtures first, then pinned states, keeping each group's order", () => {
    const states = [pin("p1", "Send reminder"), fx("", "Normal"), pin("p2", "Filters"), fx("empty", "Empty")];
    expect(orderedStates(states).map((s) => s.id)).toEqual(["", "empty", "p1", "p2"]);
  });

  it("builds Ledgerly's fixture states: live data, the declared ones, then the held request states", () => {
    const states = fixtureStates({ query: "state", values: ["empty", "error"] });
    expect(states.map((s) => s.label)).toEqual(["Normal", "Empty", "Error", "Loading", "Request error"]);
    expect(fixtureStates(null).map((s) => s.id)).toEqual(["", "loading", "request-error"]);
    // An app that declares its own loading state keeps it once.
    expect(fixtureStates({ query: "s", values: ["loading"] }).filter((s) => s.id === "loading")).toHaveLength(1);
  });

  it("reads the chip as the state showing, then its place among the states", () => {
    const states = fixtureStates({ query: "state", values: ["empty", "error"] });
    expect(chipText({ states, current: null }, false)).toEqual({ label: "Normal", index: 1, count: 5 });
    expect(chipText({ states, current: "empty" }, false)).toEqual({ label: "Empty", index: 2, count: 5 });
    expect(chipText({ states: [], current: null }, false)).toBeNull();
    // AU-4 (#1193): the state and its place, "Overdue · 2 of 3", never "Data 5".
    const ledgerly = [fx("", "Normal"), fx("overdue", "Overdue"), fx("empty", "Empty")];
    expect(chipLine(chipText({ states: ledgerly, current: "overdue" }, false)!)).toBe("Overdue · 2 of 3");
  });

  it("cycles → and ← with wraparound", () => {
    const facts = { states: [fx("", "Normal"), fx("empty", "Empty"), fx("loading", "Loading")], current: null };
    expect(cycleState(facts, 1)).toBe("empty");
    expect(cycleState(facts, -1)).toBe("loading");
    expect(cycleState({ ...facts, current: "loading" }, 1)).toBe("");
    expect(cycleState({ ...facts, current: "empty" }, -1)).toBe("");
    expect(cycleState({ states: [fx("", "Normal")], current: null }, 1)).toBeNull();
  });

  it("uses the Simple words: Looks like Normal, Empty, Loading, Problem", () => {
    const states = fixtureStates({ query: "state", values: ["empty", "error"] });
    expect(states.map(simpleLabel)).toEqual(["Normal", "Empty", "Problem", "Loading", "Problem"]);
    // Simple shows one row per word.
    expect(menuStates(states, true).map(simpleLabel)).toEqual(["Normal", "Empty", "Problem", "Loading"]);
    expect(chipText({ states, current: "request-error" }, true)).toEqual({ label: "Problem", index: 3, count: 4 });
    // A state Simple folds into another row still cycles from that row.
    expect(cycleState({ states, current: "request-error" }, 1, true)).toBe("loading");
    expect(simpleLabel(pin("p", "Send reminder"))).toBe("Send reminder");
  });

  it("hints where each state comes from", () => {
    expect([fx("", "Normal"), fx("empty", "Empty"), fx("loading", "L"), fx("request-error", "R"), pin("p", "P")].map(stateHint)).toEqual([
      "as it is now",
      "sample data",
      "still loading",
      "didn't load",
      "pinned",
    ]);
  });

  it("doesn't count a state the page has no look for, and gives no place to an only look", () => {
    const states = [fx("", "Normal"), { ...fx("loading", "Loading"), missing: "normal" as const }];
    expect(menuStates(states, false).map((s) => s.id)).toEqual([""]);
    expect(chipLine(chipText({ states, current: null }, false)!)).toBe("Normal");
    expect(cycleState({ states, current: null }, 1)).toBeNull();
  });
});
