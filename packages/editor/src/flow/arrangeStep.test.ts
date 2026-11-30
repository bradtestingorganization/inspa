import { describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import { COL_GAP } from "./arrange.js";
import { arrangeStep, movedByHand, placesAfter } from "./arrangeStep.js";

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

  it("orders by the flow's steps, not by the links found in the code (a nav from every screen)", () => {
    const frames = [frame("a", "/a", 0, 0), frame("b", "/b", 0, 2000), frame("c", "/c", 0, 4000)];
    const nav = (["a", "b", "c"] as const).flatMap((from) =>
      (["a", "b", "c"] as const).filter((to) => to !== from).map((to) => ({ from, to, kind: "link" as const })),
    );
    const step = arrangeStep(frames, [...nav, { from: "a", to: "b" }, { from: "b", to: "c" }]);
    expect(step.moves).toEqual([
      { id: "b", x: 1280 + COL_GAP, y: 0 },
      { id: "c", x: 2 * (1280 + COL_GAP), y: 0 },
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

  it("leaves a frame moved by hand where it is, and does not take its corner as the layout's", () => {
    const frames = [frame("a", "/", 0, 0), frame("b", "/b", 1280 + COL_GAP, 0), frame("c", "/c", -4000, -3000)];
    const arrows = [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
    ];
    const step = arrangeStep(frames, arrows, { moved: new Set(["c"]) });
    expect(step).toEqual({ moves: [], back: [] });
  });

  it("Rearrange everything moves the frames moved by hand too", () => {
    const frames = [frame("a", "/", 0, 0), frame("b", "/b", 1280 + COL_GAP, 0), frame("c", "/c", 0, 1500)];
    const arrows = [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
    ];
    const step = arrangeStep(frames, arrows, { moved: new Set(["c"]), everything: true });
    expect(step.moves).toEqual([{ id: "c", x: 2 * (1280 + COL_GAP), y: 0 }]);
    expect(step.back).toEqual([{ id: "c", x: 0, y: 1500 }]);
  });

  it("tells the frames moved by hand from where the last arrange left them; a new frame is not one", () => {
    const frames = [frame("a", "/", 0, 0), frame("b", "/b", 500, 0)];
    const placed = placesAfter(frames, [{ id: "b", x: 1360, y: 0 }]);
    expect(placed.get("a")).toEqual({ x: 0, y: 0 });
    expect(placed.get("b")).toEqual({ x: 1360, y: 0 });
    const now = [frame("a", "/", 0, 0), frame("b", "/b", 1360, 60), frame("n", "/n", 9000, 0)];
    expect([...movedByHand(now, placed)]).toEqual(["b"]);
    expect(movedByHand(now, null).size).toBe(0);
  });

  it("Rearrange everything keeps the layout's corner where the arranged frames are, not where a moved one was dragged", () => {
    const frames = [frame("a", "/", 0, 0), frame("b", "/b", 1280 + COL_GAP, 0), frame("c", "/c", -4000, -3000)];
    const arrows = [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
    ];
    const step = arrangeStep(frames, arrows, { moved: new Set(["c"]), everything: true });
    expect(step.moves).toEqual([{ id: "c", x: 2 * (1280 + COL_GAP), y: 0 }]);
  });
});
