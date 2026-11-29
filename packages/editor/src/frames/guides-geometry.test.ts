import { describe, expect, it } from "vitest";
import { HOUSE_GAP, onScreen, snapFrame, SNAP_PX, viewRect, type Rect } from "./guides-geometry.js";

const other: Rect = { x: 0, y: 0, w: 1280, h: 800 };

describe("snapFrame (OV-13)", () => {
  it("snaps a left edge to another frame's left edge, with a vertical guide spanning both", () => {
    const s = snapFrame({ x: 4, y: 1000, w: 1280, h: 800 }, [other], { zoom: 1 });
    expect(s.x).toBe(0);
    expect(s.y).toBe(1000);
    expect(s.guides).toEqual([{ axis: "x", at: 0, from: 0, to: 1800 }]);
  });

  it("snaps centre to centre", () => {
    const s = snapFrame({ x: 437, y: 1000, w: 400, h: 300 }, [other], { zoom: 1 });
    expect(s.x).toBe(440); // 440 + 200 = 640, the other's centre
    expect(s.guides[0]).toMatchObject({ axis: "x", at: 640 });
  });

  it("does not line a centre up with an edge", () => {
    // Its centre (1284) is 4 px from the other's right edge (1280); its edges are far from everything.
    const s = snapFrame({ x: 1084, y: 1000, w: 400, h: 300 }, [other], { zoom: 1 });
    expect(s.x).toBe(1084);
    expect(s.guides).toEqual([]);
  });

  it("snaps to the 80 px house gap beside a frame, with a gap guide and label", () => {
    const s = snapFrame({ x: 1280 + HOUSE_GAP + 5, y: 3, w: 1280, h: 800 }, [other], { zoom: 1 });
    expect(s.x).toBe(1360);
    expect(s.y).toBe(0); // and its top to the other's top
    const gap = s.guides.find((g) => g.gap);
    expect(gap).toEqual({ axis: "y", at: 400, from: 1280, to: 1360, gap: 80 });
  });

  it("snaps to the gap before a frame, and below one", () => {
    const before = snapFrame({ x: -1280 - HOUSE_GAP - 3, y: 0, w: 1280, h: 800 }, [other], { zoom: 1 });
    expect(before.x).toBe(-1360);
    expect(before.guides.find((g) => g.gap)).toMatchObject({ from: -80, to: 0 });
    const below = snapFrame({ x: 0, y: 800 + HOUSE_GAP - 4, w: 1280, h: 800 }, [other], { zoom: 1 });
    expect(below.y).toBe(880);
    expect(below.guides.find((g) => g.gap)).toMatchObject({ axis: "x", from: 800, to: 880, gap: 80 });
  });

  it("only snaps a gap when the frames sit side by side", () => {
    // 85 px right of the other, but entirely below it: no gap to measure.
    const s = snapFrame({ x: 1365, y: 2000, w: 1280, h: 800 }, [other], { zoom: 1 });
    expect(s.guides.some((g) => g.gap)).toBe(false);
    expect(s.x).toBe(1365);
  });

  it("⌘ held turns snapping off", () => {
    const s = snapFrame({ x: 4, y: 1000, w: 1280, h: 800 }, [other], { zoom: 1, off: true });
    expect(s).toEqual({ x: 4, y: 1000, guides: [] });
  });

  it("the threshold is in screen px: wider in canvas px at 25%, narrower at 200%", () => {
    const at = (x: number, zoom: number) => snapFrame({ x, y: 1000, w: 1280, h: 800 }, [other], { zoom }).x;
    // 25%: 6 screen px is 24 canvas px.
    expect(at(SNAP_PX * 4 - 1, 0.25)).toBe(0);
    expect(at(SNAP_PX * 4 + 2, 0.25)).toBe(SNAP_PX * 4 + 2);
    // 200%: 6 screen px is 3 canvas px.
    expect(at(3, 2)).toBe(0);
    expect(at(4, 2)).toBe(4);
  });

  it("the nearest candidate wins across frames", () => {
    const s = snapFrame({ x: 1000, y: 1003, w: 200, h: 200 }, [other, { x: 1001, y: 2000, w: 100, h: 100 }], { zoom: 1 });
    expect(s.x).toBe(1001);
  });

  it("nothing to snap to leaves the frame where the pointer put it", () => {
    expect(snapFrame({ x: 5, y: 5, w: 10, h: 10 }, [], { zoom: 1 })).toEqual({ x: 5, y: 5, guides: [] });
  });
});

describe("the viewport cull", () => {
  it("keeps only frames that touch the view", () => {
    const view = viewRect({ x: -100, y: 0, zoom: 0.5 }, 1000, 800); // canvas 200..2200 × 0..1600
    expect(view).toEqual({ x: 200, y: 0, w: 2000, h: 1600 });
    const frames = [
      { id: "a", ...other },
      { id: "b", x: 3000, y: 0, w: 100, h: 100 },
      { id: "c", x: 0, y: 1700, w: 100, h: 100 },
    ];
    expect(onScreen(frames, view).map((f) => f.id)).toEqual(["a"]);
  });
});
