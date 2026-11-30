import { describe, expect, it } from "vitest";
import { arrivalPlan, pickDelta, RISE } from "./optionMotion.js";

describe("RN-8 option motion", () => {
  it("options rise and fade in, 40 ms apart, in order", () => {
    const plan = arrivalPlan(["option-a", "option-b", "option-c"], false);
    expect(plan.map((s) => s.id)).toEqual(["option-a", "option-b", "option-c"]);
    expect(plan.map((s) => s.delay)).toEqual([0, 40, 80]);
    expect(plan[0]!.keyframes).toEqual([
      { opacity: 0, translate: `0 ${RISE}px` },
      { opacity: 1, translate: "0 0" },
    ]);
  });

  it("reduced motion keeps the fade and drops the rise and the stagger", () => {
    const plan = arrivalPlan(["option-a", "option-b"], true);
    expect(plan.map((s) => s.delay)).toEqual([0, 0]);
    for (const s of plan) expect(s.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
  });

  it("nothing arrives, nothing plays", () => {
    expect(arrivalPlan([], false)).toEqual([]);
  });

  it("the winner travels from its place onto the original's", () => {
    // Options line up right of the original, 80 px apart: B is the second one.
    expect(pickDelta({ x: 2 * (400 + 80), y: 0 }, { x: 0, y: 0 })).toEqual({ dx: -960, dy: 0 });
    expect(pickDelta({ x: 100, y: 40 }, { x: 100, y: 40 })).toEqual({ dx: 0, dy: 0 });
  });
});
