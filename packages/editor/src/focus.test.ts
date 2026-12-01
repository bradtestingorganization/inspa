/** Frame focus (E04 FR-1): it is a selected frame, follows a single click, and Esc leaves it before the selection. */
import { describe, expect, it } from "vitest";
import { createViewStore } from "./view.js";

describe("frame focus", () => {
  it("focusing selects the frame, and focusFrame(null) keeps the selection", () => {
    const v = createViewStore();
    v.getState().focusFrame("a");
    expect(v.getState()).toMatchObject({ focusedFrame: "a", selected: "a", selection: ["a"] });
    v.getState().focusFrame(null);
    expect(v.getState()).toMatchObject({ focusedFrame: null, selected: "a" });
  });

  it("a click on another frame moves the focus; empty canvas or a marquee clears it", () => {
    const v = createViewStore();
    v.getState().focusFrame("a");
    v.getState().select("b");
    expect(v.getState().focusedFrame).toBe("b");
    v.getState().selectMany(["a", "b"]);
    expect(v.getState().focusedFrame).toBeNull();
    v.getState().focusFrame("a");
    v.getState().select(null);
    expect(v.getState()).toMatchObject({ focusedFrame: null, selected: null });
  });

  it("selecting without focus never focuses", () => {
    const v = createViewStore();
    v.getState().select("a");
    expect(v.getState().focusedFrame).toBeNull();
  });
});
