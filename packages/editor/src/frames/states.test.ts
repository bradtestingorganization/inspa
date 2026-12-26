import { describe, expect, it } from "vitest";
import type { FrameStateFact } from "./facts.js";
import { cycleState, fixtureStates, menuStates, orderedStates, shownState, stateName } from "./states.js";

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

  it("cycles → and ← with wraparound", () => {
    const facts = { states: [fx("", "Normal"), fx("empty", "Empty"), fx("loading", "Loading")], current: null };
    expect(cycleState(facts, 1)).toBe("empty");
    expect(cycleState(facts, -1)).toBe("loading");
    expect(cycleState({ ...facts, current: "loading" }, 1)).toBe("");
    expect(cycleState({ ...facts, current: "empty" }, -1)).toBe("");
    expect(cycleState({ states: [fx("", "Normal")], current: null }, 1)).toBeNull();
  });

  it("names each state once, by what it is", () => {
    const states = [...fixtureStates({ query: "state", values: ["empty", "error"] }), fx("error-banner", "Error banner"), pin("p", "Error")];
    expect(menuStates(states).map(stateName)).toEqual(["Normal", "Empty", "Error", "Loading", "Error banner", "Error"]);
    // A failed request shows as the app's own Error, and cycles from there.
    expect(shownState({ states, current: "request-error" })?.id).toBe("error");
    expect(shownState({ states, current: "p" })?.id).toBe("p");
    expect(cycleState({ states, current: "request-error" }, 1)).toBe("loading");
    expect(menuStates(fixtureStates(null)).map(stateName)).toEqual(["Normal", "Loading", "Error"]);
  });

  it("leaves out a state the page has no look for", () => {
    const states = [fx("", "Normal"), { ...fx("loading", "Loading"), missing: "normal" as const }];
    expect(menuStates(states).map((s) => s.id)).toEqual([""]);
    expect(cycleState({ states, current: null }, 1)).toBeNull();
  });
});
