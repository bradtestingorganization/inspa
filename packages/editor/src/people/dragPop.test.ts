import { describe, expect, it } from "vitest";
import { cancelComment, clampOffset } from "./dragPop.js";

const size = { w: 280, h: 100 };
const host = { w: 1000, h: 600 };

describe("clampOffset", () => {
  it("leaves an offset that fits", () => {
    expect(clampOffset({ x: 100, y: 100 }, { x: 50, y: -20 }, size, host)).toEqual({ x: 50, y: -20 });
  });
  it("stops at each edge, 8 px in", () => {
    expect(clampOffset({ x: 100, y: 100 }, { x: -500, y: -500 }, size, host)).toEqual({ x: -92, y: -92 });
    expect(clampOffset({ x: 100, y: 100 }, { x: 5000, y: 5000 }, size, host)).toEqual({ x: 612, y: 392 });
  });
});

describe("cancelComment", () => {
  const s = { target: { src: "a" }, text: "draft", commenting: true };
  it("drops the draft and the pin and leaves the tool", () => {
    expect(cancelComment(s, false)).toEqual({ target: null, text: "", commenting: false });
  });
  it("stays in the tool with Shift", () => {
    expect(cancelComment(s, true)).toEqual({ target: null, text: "", commenting: true });
  });
});
