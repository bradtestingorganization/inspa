import { describe, expect, it } from "vitest";
import { runsAnchor } from "./anchor.js";
import { CAPSULE, CAPSULE_NARROW, GAP, placeComposer } from "./placement.js";

// T-CM-02 (master doc › V3-08 Composer): the capsule is centred in the free canvas for each combination of side panel
// (closed, 292 wide) and inspector (closed, 296 wide) at 1440, 1280 and 1024 px; 520 wide, 360 under 1280; it never
// overlaps either island. The rail column ends at 52 (12 + 40); an open panel adds its 292.
describe("T-CM-02 placeComposer: centred in the free canvas", () => {
  const RAIL = 52;
  const PANEL = 292;
  const INSPECTOR = 296;
  for (const width of [1440, 1280, 1024]) {
    for (const panel of [false, true]) {
      for (const inspector of [false, true]) {
        it(`${width} px, panel ${panel ? "open" : "closed"}, inspector ${inspector ? "open" : "closed"}`, () => {
          const leftEdge = RAIL + (panel ? PANEL : 0);
          const rightEdge = inspector ? width - 12 - INSPECTOR : width;
          const p = placeComposer({ width, leftEdge, rightEdge });
          expect(Math.abs(p.centre - (leftEdge + rightEdge) / 2)).toBeLessThanOrEqual(1);
          // The wrap spans exactly the free canvas, so the capsule centred in it is centred there.
          expect(p.left).toBe(leftEdge);
          expect(width - p.right).toBe(rightEdge);
          const wanted = width < 1280 ? CAPSULE_NARROW : CAPSULE;
          expect(p.capsule).toBe(Math.min(wanted, rightEdge - leftEdge - 2 * GAP));
          // Never over either island.
          expect(p.centre - p.capsule / 2).toBeGreaterThanOrEqual(leftEdge + GAP);
          expect(p.centre + p.capsule / 2).toBeLessThanOrEqual(rightEdge - GAP);
        });
      }
    }
  }

  it("is 520 at 1440 and 1280, 360 at 1024", () => {
    expect(placeComposer({ width: 1440, leftEdge: 52, rightEdge: 1440 }).capsule).toBe(520);
    expect(placeComposer({ width: 1280, leftEdge: 52, rightEdge: 1280 }).capsule).toBe(520);
    expect(placeComposer({ width: 1024, leftEdge: 52, rightEdge: 1024 }).capsule).toBe(360);
  });

  it("re-centres when a side opens (MO-CM-18): the centre moves with the free canvas", () => {
    const closed = placeComposer({ width: 1440, leftEdge: 52, rightEdge: 1440 });
    const both = placeComposer({ width: 1440, leftEdge: 344, rightEdge: 1132 });
    expect(closed.centre).toBe(746);
    expect(both.centre).toBe(738);
  });
});

describe("the runs column anchors on the composer", () => {
  it("ends 8 px above the capsule top-left corner, wherever placement put it", () => {
    expect(runsAnchor({ left: 140, top: 700, width: 800, height: 48 })).toEqual({ left: 140, top: 692 });
  });
});
