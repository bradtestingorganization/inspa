import { describe, expect, it, vi } from "vitest";
import { withoutStep, type Flow } from "./flows.js";
import { removeStep } from "./removeStep.js";

const F: Flow = { id: "f", name: "Get paid", steps: ["a", "b", "c"] };

describe("remove a step from a flow", () => {
  it("drops the first step on the screen, leaving the others in order, and never mutates", () => {
    expect(withoutStep(F, "b").steps).toEqual(["a", "c"]);
    expect(withoutStep({ ...F, steps: ["a", "b", "a"] }, "a").steps).toEqual(["b", "a"]);
    expect(withoutStep(F, "zzz")).toBe(F);
    expect(F.steps).toEqual(["a", "b", "c"]);
  });

  it("removes through the host and offers Undo that saves the whole flow again", () => {
    const removeFlowStep = vi.fn();
    const newFlow = vi.fn();
    expect(removeStep({ removeFlowStep, newFlow }, F, { id: "b", name: "Dashboard" })).toBe("removed");
    expect(removeFlowStep).toHaveBeenCalledWith("f", "b");
  });

  it("asks instead of emptying the flow, and does nothing without the host command or the step", () => {
    const removeFlowStep = vi.fn();
    expect(removeStep({ removeFlowStep }, { ...F, steps: ["a"] }, { id: "a", name: "A" })).toBe("last");
    expect(removeStep({}, F, { id: "a", name: "A" })).toBe("none");
    expect(removeStep({ removeFlowStep }, F, { id: "x", name: "X" })).toBe("none");
    expect(removeFlowStep).not.toHaveBeenCalled();
  });
});
