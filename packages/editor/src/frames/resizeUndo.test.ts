import { afterEach, describe, expect, it, vi } from "vitest";
import { clearResize, resized, resizedText, stillPending, undoResize } from "./resizeUndo.js";

afterEach(() => clearResize());

describe("a frame's resize as one undo step (FR-1)", () => {
  it("says the new size in the toast's words", () => {
    expect(resizedText(1024, 800)).toBe("Resized to 1024 × 800");
    expect(resizedText(767.6, 800.2)).toBe("Resized to 768 × 800");
  });

  it("is pending only while the frame still has the size it set", () => {
    const step = { id: "s1", from: { w: 1280, h: 800 }, to: { w: 1024, h: 800 } };
    expect(stillPending(step, { w: 1024, h: 800 })).toBe(true);
    expect(stillPending(step, { w: 768, h: 800 })).toBe(false);
    expect(stillPending(step, null)).toBe(false);
  });

  it("undo puts the old size back once, and not after something else resized it", () => {
    const resize = vi.fn();
    let size = { w: 1024, h: 800 };
    resized({ id: "s1", from: { w: 1280, h: 800 }, to: { w: 1024, h: 800 } }, resize, () => size);
    expect(undoResize()).toBe(true);
    expect(resize).toHaveBeenCalledWith("s1", 1280, 800);
    expect(undoResize()).toBe(false);

    resized({ id: "s1", from: { w: 1280, h: 800 }, to: { w: 1024, h: 800 } }, resize, () => size);
    size = { w: 640, h: 800 };
    expect(undoResize()).toBe(false);
    expect(resize).toHaveBeenCalledTimes(1);
  });
});
