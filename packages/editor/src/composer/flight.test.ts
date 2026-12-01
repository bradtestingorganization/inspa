// T-CM-04 (master doc › V3-08 Composer, MO-CM-10 the send drop): flightPath(from, to, reduced) starts at the text box's
// centre, ends at the target's centre, peaks above both (an arc, never a straight line); returns null under reduced
// motion; a target off the canvas ends on the canvas edge nearest it.
import { describe, expect, it } from "vitest";
import { dropAt, flightPath } from "./flight.js";

const TEXT = { left: 500, top: 820, width: 300, height: 21 };
const PILL = { left: 1040, top: 350, width: 60, height: 20 };
const CANVAS = { left: 0, top: 0, width: 1440, height: 900 };

describe("T-CM-04 flightPath", () => {
  it("starts at the text box centre and ends at the target centre", () => {
    const p = flightPath(TEXT, PILL, false, CANVAS)!;
    expect(p.start).toEqual({ x: 650, y: 830.5 });
    expect(p.end).toEqual({ x: 1070, y: 360 });
    expect(p.offscreen).toBe(false);
  });

  it("peaks above both ends", () => {
    const p = flightPath(TEXT, PILL, false, CANVAS)!;
    expect(p.peak.y).toBeLessThan(Math.min(p.start.y, p.end.y));
    // The middle of the flight is above the straight line between the ends.
    const mid = dropAt(p, 0.5, 0.5);
    expect(mid.y).toBeLessThan((p.start.y + p.end.y) / 2);
    expect(dropAt(p, 0, 0)).toEqual(p.start);
    expect(dropAt(p, 1, 1)).toEqual(p.end);
  });

  it("is null under reduced motion", () => {
    expect(flightPath(TEXT, PILL, true, CANVAS)).toBeNull();
  });

  it("a target off the canvas ends on the nearest canvas edge", () => {
    const right = flightPath(TEXT, { left: 1600, top: 300, width: 40, height: 20 }, false, CANVAS)!;
    expect(right.offscreen).toBe(true);
    expect(right.end).toEqual({ x: 1440, y: 310 });
    const above = flightPath(TEXT, { left: 600, top: -200, width: 40, height: 20 }, false, CANVAS)!;
    expect(above.end).toEqual({ x: 620, y: 0 });
  });
});
