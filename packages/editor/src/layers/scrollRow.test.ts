import { describe, expect, it } from "vitest";
import { nearestScrollTop } from "./scrollRow.js";

// V3-06 MO-LS-8: the selected row scrolls into view inside the tree's own scroller, never any element around it.
describe("nearestScrollTop", () => {
  const view = { scrollTop: 100, height: 300 };
  it("leaves a row that is already in view where it is", () => {
    expect(nearestScrollTop(view, { top: 120, height: 28 })).toBeNull();
    expect(nearestScrollTop(view, { top: 372, height: 28 })).toBeNull();
  });
  it("brings a row above the view to the view's top", () => {
    expect(nearestScrollTop(view, { top: 40, height: 28 })).toBe(40);
  });
  it("brings a row below the view to the view's bottom", () => {
    expect(nearestScrollTop(view, { top: 500, height: 28 })).toBe(228);
  });
  it("shows the top of a row taller than the view", () => {
    expect(nearestScrollTop(view, { top: 500, height: 400 })).toBe(500);
  });
  it("never asks for a negative scroll", () => {
    expect(nearestScrollTop({ scrollTop: 10, height: 300 }, { top: -4, height: 28 })).toBe(0);
  });
});
