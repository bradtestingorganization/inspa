import { describe, expect, it } from "vitest";
import { createViewStore } from "../view.js";
import { CLEARANCE, layoutConnectors, nearestConnector, segmentHits } from "./connectors.js";

const frame = (id: string, x: number, y: number, w = 200, h = 140) => ({ id, x, y, w, h });

describe("nearestConnector (bundled connectors, E05 › Select)", () => {
  it("picks the line the point is nearest, not the one drawn last", () => {
    const a = {
      id: "a",
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
    };
    const b = {
      id: "b",
      points: [
        { x: 0, y: 4 },
        { x: 100, y: 4 },
      ],
    };
    expect(nearestConnector([a, b], { x: 50, y: 0.5 })).toBe("a");
    expect(nearestConnector([a, b], { x: 50, y: 3.5 })).toBe("b");
    expect(nearestConnector([a, b], { x: 50, y: 2 })).toBe("a");
    expect(nearestConnector([], { x: 0, y: 0 })).toBeNull();
  });
  it("keeps a found link apart from the flow step between the same frames", () => {
    const frames = [frame("a", 0, 0), frame("b", 400, 0)];
    const ids = layoutConnectors(frames, [
      { from: "a", to: "b" },
      { from: "a", to: "b", kind: "link" },
    ]).map((c) => c.id);
    expect(new Set(ids).size).toBe(2);
  });
});

describe("layoutConnectors (FR-12)", () => {
  it("routes each arrow from the source's right edge into the target's left edge, and keeps its kind and text", () => {
    const frames = [frame("a", 0, 0), frame("b", 400, 0)];
    const [c] = layoutConnectors(frames, [{ from: "a", to: "b", kind: "link", text: "Globex row" }]);
    expect(c).toBeDefined();
    expect(c!.points[0]).toMatchObject({ x: 200 });
    expect(c!.points.at(-1)).toMatchObject({ x: 400 });
    expect(c!.kind).toBe("link");
    expect(c!.text).toBe("Globex row");
    expect(c!.d.startsWith("M200 ")).toBe(true);
  });

  it("an arrow without a kind (a flow step) has no kind, and arrows to missing frames are left out", () => {
    const frames = [frame("a", 0, 0), frame("b", 400, 0)];
    const out = layoutConnectors(frames, [
      { from: "a", to: "b" },
      { from: "a", to: "gone" },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.kind).toBeNull();
  });

  it("goes round a frame in the way, clear of it", () => {
    const frames = [frame("a", 0, 0), frame("mid", 300, -40, 200, 220), frame("b", 700, 0)];
    const [c] = layoutConnectors(frames, [{ from: "a", to: "b" }]);
    const mid = { x: 300 - CLEARANCE + 1, y: -40 - 32 - CLEARANCE + 1, w: 200 + 2 * CLEARANCE - 2, h: 220 + 32 + 2 * CLEARANCE - 2 };
    for (let i = 0; i < c!.points.length - 1; i++) expect(segmentHits(c!.points[i]!, c!.points[i + 1]!, mid)).toBe(false);
  });

  it("keeps clear of headers that grew at low zoom (headerRoom)", () => {
    const frames = [frame("a", 0, 0), frame("mid", 300, -40, 200, 220), frame("b", 700, 0)];
    const room = 128;
    const [c] = layoutConnectors(frames, [{ from: "a", to: "b" }], false, room);
    const mid = { x: 300 - CLEARANCE + 1, y: -40 - room - CLEARANCE + 1, w: 200 + 2 * CLEARANCE - 2, h: 220 + room + 2 * CLEARANCE - 2 };
    for (let i = 0; i < c!.points.length - 1; i++) expect(segmentHits(c!.points[i]!, c!.points[i + 1]!, mid)).toBe(false);
  });

  it("below 15% zoom is straight, frame to frame, with no corners", () => {
    const frames = [frame("a", 0, 0), frame("b", 400, 300)];
    const [c] = layoutConnectors(frames, [{ from: "a", to: "b" }], true);
    expect(c!.points).toHaveLength(2);
    expect(c!.d).not.toContain("Q");
  });

  it("re-routes from the frames it is given: moving a frame moves the route", () => {
    const arrows = [{ from: "a", to: "b" }];
    const before = layoutConnectors([frame("a", 0, 0), frame("b", 400, 0)], arrows)[0]!;
    const after = layoutConnectors([frame("a", 0, 0), frame("b", 400, 300)], arrows)[0]!;
    expect(after.d).not.toBe(before.d);
    expect(after.points.at(-1)!.y).toBeGreaterThan(before.points.at(-1)!.y);
  });
});

describe("frames in a row", () => {
  it("join with a straight line, no bends", () => {
    const [c] = layoutConnectors([frame("a", 0, 0), frame("b", 400, 0)], [{ from: "a", to: "b" }]);
    expect(c!.points).toHaveLength(2);
    expect(c!.points[0]!.y).toBe(c!.points[1]!.y);
  });
});

describe("⇧C (view store)", () => {
  it("toggles every connector at full strength", () => {
    const v = createViewStore();
    expect(v.getState().allConnectors).toBe(false);
    v.getState().toggleConnectors();
    expect(v.getState().allConnectors).toBe(true);
    v.getState().toggleConnectors();
    expect(v.getState().allConnectors).toBe(false);
  });
});
