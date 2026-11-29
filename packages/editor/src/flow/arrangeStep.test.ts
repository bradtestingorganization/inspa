import { describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import { COL_GAP } from "./arrange.js";
import { arrangeStep } from "./arrangeStep.js";

const frame = (id: string, route: string, x: number, y: number, extra: Partial<Frame> = {}): Frame => ({
  id,
  name: id,
  route,
  x,
  y,
  w: 1280,
  h: 800,
  src: null,
  ...extra,
});

describe("arrangeStep (FR-15 as one canvas step)", () => {
  it("lays the screens out in navigation order from the frames' top-left corner, with the undo", () => {
    const frames = [frame("a", "/", 100, 50), frame("c", "/c", 5000, 3000), frame("b", "/b", 100, 2000)];
    const step = arrangeStep(frames, [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
    ]);
    expect(step.moves).toEqual([
      { id: "c", x: 100 + 2 * (1280 + COL_GAP), y: 50 },
      { id: "b", x: 100 + 1280 + COL_GAP, y: 50 },
    ]);
    expect(step.back).toEqual([
      { id: "c", x: 5000, y: 3000 },
      { id: "b", x: 100, y: 2000 },
    ]);
  });

  it("leaves out frames already in place, so a second arrange is no step at all", () => {
    const frames = [frame("a", "/", 0, 0), frame("b", "/b", 1280 + COL_GAP, 0)];
    expect(arrangeStep(frames, [{ from: "a", to: "b" }])).toEqual({
      moves: [],
      back: [],
    });
  });

  it("parks drafts in a row below the screens", () => {
    const frames = [frame("a", "/", 0, 0), frame("d", "", 9000, 9000, { draft: true })];
    const step = arrangeStep(frames, []);
    expect(step.moves).toEqual([{ id: "d", x: 0, y: 800 + 120 }]);
  });

  it("is empty with no frames", () => {
    expect(arrangeStep([], [])).toEqual({ moves: [], back: [] });
  });
});
