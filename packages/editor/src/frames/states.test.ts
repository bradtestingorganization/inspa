import { describe, expect, it } from "vitest";
import type { FrameStateFact } from "./facts.js";
import { chipText, cycleState, fixtureStates, menuStates, orderedStates, simpleLabel, stackOf, stateHint } from "./states.js";

const fx = (id: string, label: string): FrameStateFact => ({ id, label, kind: "fixture", count: 0 });
const pin = (id: string, label: string): FrameStateFact => ({ id, label, kind: "pinned", count: 0 });

describe("frame states (FR-3)", () => {
  it("lists fixtures first, then pinned states, keeping each group's order", () => {
    const states = [pin("p1", "Send reminder"), fx("", "Data"), pin("p2", "Filters"), fx("empty", "Empty")];
    expect(orderedStates(states).map((s) => s.id)).toEqual(["", "empty", "p1", "p2"]);
  });

  it("builds Ledgerly's fixture states: live data, the declared ones, then the held request states", () => {
    const states = fixtureStates({ query: "state", values: ["empty", "error"] });
    expect(states.map((s) => s.label)).toEqual(["Data", "Empty", "Error", "Loading", "Request error"]);
    expect(fixtureStates(null).map((s) => s.id)).toEqual(["", "loading", "request-error"]);
    // An app that declares its own loading state keeps it once.
    expect(fixtureStates({ query: "s", values: ["loading"] }).filter((s) => s.id === "loading")).toHaveLength(1);
  });

  it("reads the chip as the state showing, then how many there are", () => {
    const states = fixtureStates({ query: "state", values: ["empty", "error"] });
    expect(chipText({ states, current: null }, false)).toEqual({ label: "Data", count: 5 });
    expect(chipText({ states, current: "empty" }, false)).toEqual({ label: "Empty", count: 5 });
    expect(chipText({ states: [], current: null }, false)).toBeNull();
  });

  it("cycles → and ← with wraparound", () => {
    const facts = { states: [fx("", "Data"), fx("empty", "Empty"), fx("loading", "Loading")], current: null };
    expect(cycleState(facts, 1)).toBe("empty");
    expect(cycleState(facts, -1)).toBe("loading");
    expect(cycleState({ ...facts, current: "loading" }, 1)).toBe("");
    expect(cycleState({ ...facts, current: "empty" }, -1)).toBe("");
    expect(cycleState({ states: [fx("", "Data")], current: null }, 1)).toBeNull();
  });

  it("uses the Simple words: Looks like Normal, Empty, Loading, Problem", () => {
    const states = fixtureStates({ query: "state", values: ["empty", "error"] });
    expect(states.map(simpleLabel)).toEqual(["Normal", "Empty", "Problem", "Loading", "Problem"]);
    // Simple shows one row per word.
    expect(menuStates(states, true).map(simpleLabel)).toEqual(["Normal", "Empty", "Problem", "Loading"]);
    expect(chipText({ states, current: "request-error" }, true)).toEqual({ label: "Problem", count: 4 });
    // A state Simple folds into another row still cycles from that row.
    expect(cycleState({ states, current: "request-error" }, 1, true)).toBe("loading");
    expect(simpleLabel(pin("p", "Send reminder"))).toBe("Send reminder");
  });

  it("hints where each state comes from", () => {
    expect([fx("", "Data"), fx("empty", "Empty"), fx("loading", "L"), fx("request-error", "R"), pin("p", "P")].map(stateHint)).toEqual([
      "live",
      "fixture",
      "held",
      "failed",
      "pinned",
    ]);
  });
});

describe("the state stack (FR-4)", () => {
  const five = fixtureStates({ query: "state", values: ["empty", "error"] });

  it("puts the next two states behind the frame and counts the rest", () => {
    const { sheets, more } = stackOf({ states: five, current: null });
    expect(sheets.map((s) => s.id)).toEqual(["empty", "error"]);
    expect(more).toBe(2);
  });

  it("wraps round after the last state, so the old state tucks behind", () => {
    const { sheets, more } = stackOf({ states: five, current: "request-error" });
    expect(sheets.map((s) => s.id)).toEqual(["", "empty"]);
    expect(more).toBe(2);
    // Bringing Empty forward from Data puts Data at the back of the stack.
    expect(stackOf({ states: five, current: "empty" }).sheets.map((s) => s.id)).toEqual(["error", "loading"]);
  });

  it("stacks pinned states after the fixtures", () => {
    const states = [pin("p1", "Send reminder"), fx("", "Data"), fx("empty", "Empty")];
    expect(stackOf({ states, current: "empty" }).sheets.map((s) => s.id)).toEqual(["p1", ""]);
  });

  it("has one sheet and no count for two states, and nothing for one or none", () => {
    expect(stackOf({ states: [fx("", "Data"), fx("empty", "Empty")], current: null })).toEqual({ sheets: [fx("empty", "Empty")], more: 0 });
    expect(stackOf({ states: [fx("", "Data")], current: null })).toEqual({ sheets: [], more: 0 });
    expect(stackOf({ states: [], current: null })).toEqual({ sheets: [], more: 0 });
  });

  it("counts the rows Simple shows: the held request error folds into Problem", () => {
    const simple = stackOf({ states: five, current: null }, true);
    expect(simple.sheets.map(simpleLabel)).toEqual(["Empty", "Problem"]);
    expect(simple.more).toBe(1);
    expect(stackOf({ states: five, current: "request-error" }, true).sheets.map(simpleLabel)).toEqual(["Loading", "Normal"]);
  });
});
