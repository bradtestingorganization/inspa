import { describe, expect, it } from "vitest";
import { SNAP_PX, snapBox, type Rect } from "./guides-geometry.js";

// Drawn layers (WF-2, DR-3): one pure snap for a move and a resize, against siblings, the parent and equal spacing.
const sib: Rect = { x: 100, y: 100, w: 100, h: 100 };

describe("snapBox: edges and centres", () => {
  it("snaps a moved box's left edge to a sibling's right edge, with a guide spanning both", () => {
    const s = snapBox({ x: 203, y: 110, w: 50, h: 50 }, [sib], { zoom: 1, equalSpacing: false });
    expect(s.box).toEqual({ x: 200, y: 110, w: 50, h: 50 });
    expect(s.guides).toEqual([{ axis: "x", at: 200, from: 100, to: 200 }]);
  });

  it("snaps centre to centre, with the distance between the two labelled on the guide", () => {
    const s = snapBox({ x: 127, y: 323, w: 50, h: 50 }, [sib], { zoom: 1 });
    expect(s.box.x + s.box.w / 2).toBe(150);
    expect(s.guides).toEqual([
      { axis: "x", at: 150, from: 100, to: 373 },
      { axis: "x", at: 150, from: 200, to: 323, gap: 123 },
    ]);
  });

  it("a resize snaps only the edge in hand and keeps the other still", () => {
    // Dragging the right edge to 197: it snaps to the sibling's right (200); the left edge stays at 10.
    const hi = snapBox({ x: 10, y: 120, w: 187, h: 50 }, [sib], { zoom: 1, edges: { x: "hi" } });
    expect(hi.box).toMatchObject({ x: 10, w: 190 });
    // Dragging the left edge to 104: it snaps to the sibling's left (100); the right edge stays at 300.
    const lo = snapBox({ x: 104, y: 400, w: 196, h: 50 }, [sib], { zoom: 1, edges: { x: "lo" } });
    expect(lo.box).toMatchObject({ x: 100, w: 200 });
    // A resized edge does not snap its centre.
    const mid = snapBox({ x: 0, y: 400, w: 301, h: 50 }, [sib], { zoom: 1, edges: { x: "hi" }, equalSpacing: false });
    expect(mid.box).toMatchObject({ x: 0, w: 301 });
  });
});

describe("snapBox: the parent and its padding", () => {
  const parent: Rect = { x: 0, y: 0, w: 400, h: 300 };
  it("snaps to the parent's edges and centre", () => {
    expect(snapBox({ x: 3, y: 40, w: 50, h: 50 }, [], { zoom: 1, parent }).box.x).toBe(0);
    expect(snapBox({ x: 40, y: 249, w: 50, h: 50 }, [], { zoom: 1, parent }).box.y).toBe(250);
    expect(snapBox({ x: 173, y: 40, w: 50, h: 50 }, [], { zoom: 1, parent }).box.x).toBe(175);
  });

  it("snaps to the padding inside the parent, with the padding as the label", () => {
    const s = snapBox({ x: 18, y: 40, w: 50, h: 50 }, [], { zoom: 1, parent, padding: 16 });
    expect(s.box.x).toBe(16);
    expect(s.guides).toEqual([{ axis: "y", at: 65, from: 0, to: 16, gap: 16 }]);
    const r = snapBox({ x: 400 - 16 - 50 + 3, y: 40, w: 50, h: 50 }, [], { zoom: 1, parent, padding: 16 });
    expect(r.box.x).toBe(334);
    expect(r.guides[0]).toMatchObject({ from: 384, to: 400, gap: 16 });
  });
});

describe("snapBox: equal spacing", () => {
  const a: Rect = { x: 0, y: 0, w: 100, h: 100 };
  const b: Rect = { x: 140, y: 0, w: 100, h: 100 }; // 40 px after a
  it("continues a row at the gap already in it, with both gaps labelled", () => {
    const s = snapBox({ x: 283, y: 0, w: 100, h: 100 }, [a, b], { zoom: 1 });
    expect(s.box.x).toBe(280);
    const gaps = s.guides.filter((g) => g.gap && g.at === 50);
    expect(gaps).toEqual([
      { axis: "y", at: 50, from: 100, to: 140, gap: 40 },
      { axis: "y", at: 50, from: 240, to: 280, gap: 40 },
    ]);
  });

  it("centres a box between two neighbours, with the two equal gaps labelled", () => {
    const left: Rect = { x: 0, y: 0, w: 100, h: 100 };
    const right: Rect = { x: 400, y: 0, w: 100, h: 100 };
    const s = snapBox({ x: 202, y: 10, w: 100, h: 50 }, [left, right], { zoom: 1 });
    expect(s.box.x).toBe(200);
    expect(s.guides.filter((g) => g.gap).map((g) => [g.from, g.to, g.gap])).toEqual([
      [100, 200, 100],
      [300, 400, 100],
    ]);
  });

  it("can be turned off", () => {
    const s = snapBox({ x: 283, y: 0, w: 100, h: 100 }, [a, b], { zoom: 1, equalSpacing: false });
    expect(s.box.x).toBe(283);
  });
});

describe("snapBox: the threshold is screen px", () => {
  // 6 screen px: 24 canvas px at 25%, 6 at 100%, 1.5 at 400%.
  const at = (x: number, zoom: number) => snapBox({ x, y: 500, w: 300, h: 50 }, [sib], { zoom, equalSpacing: false }).box.x;
  it("at 25%", () => {
    expect(at(100 + SNAP_PX * 4 - 1, 0.25)).toBe(100);
    expect(at(100 + SNAP_PX * 4 + 1, 0.25)).toBe(100 + SNAP_PX * 4 + 1);
  });
  it("at 100%", () => {
    expect(at(100 + SNAP_PX, 1)).toBe(100);
    expect(at(100 + SNAP_PX + 1, 1)).toBe(100 + SNAP_PX + 1);
  });
  it("at 400%", () => {
    expect(at(101, 4)).toBe(100);
    expect(at(102, 4)).toBe(102);
  });
});

describe("snapBox: off", () => {
  it("⌘ held snaps nothing and draws no guides", () => {
    expect(snapBox({ x: 203, y: 120, w: 50, h: 50 }, [sib], { zoom: 1, off: true })).toEqual({ box: { x: 203, y: 120, w: 50, h: 50 }, guides: [] });
  });
  it("200 siblings stay cheap per move", () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ x: (i % 20) * 60, y: Math.floor(i / 20) * 60, w: 40, h: 40 }));
    const t0 = performance.now();
    for (let i = 0; i < 60; i++) snapBox({ x: 300 + i, y: 300, w: 40, h: 40 }, many, { zoom: 1 });
    // A frame's budget is 16 ms; 60 moves well under a second even on a slow runner.
    expect((performance.now() - t0) / 60).toBeLessThan(16);
  });
});
