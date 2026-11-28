import { describe, expect, it } from "vitest";
import {
  breakpointsLayout,
  clampBreakpoint,
  DEFAULT_BREAKPOINTS,
  MAX_BREAKPOINT,
  MIN_BREAKPOINT,
  parseBreakpoints,
  serializeBreakpoints,
} from "./viewport.js";

describe("breakpoint widths (#263)", () => {
  it("defaults to phone 390 / tablet 834 / desktop 1440", () => {
    expect(DEFAULT_BREAKPOINTS.map((b) => b.width)).toEqual([390, 834, 1440]);
    expect(parseBreakpoints(null)).toEqual(DEFAULT_BREAKPOINTS);
    expect(parseBreakpoints("not json")).toEqual(DEFAULT_BREAKPOINTS);
    expect(parseBreakpoints('{"a":1}')).toEqual(DEFAULT_BREAKPOINTS);
  });

  it("round-trips remembered widths, falling back per frame", () => {
    const bps = parseBreakpoints(serializeBreakpoints([{ label: "Phone", width: 375 }, ...DEFAULT_BREAKPOINTS.slice(1)]));
    expect(bps.map((b) => b.width)).toEqual([375, 834, 1440]);
    expect(parseBreakpoints('[360, "x", 1280]').map((b) => b.width)).toEqual([360, 834, 1280]);
  });

  it("keeps 2 frames when 2 were remembered, otherwise 3", () => {
    expect(parseBreakpoints("[390, 1440]").map((b) => b.label)).toEqual(["Phone", "Tablet"]);
    expect(parseBreakpoints("[1,2,3,4,5]")).toHaveLength(3);
  });

  it("clamps typed widths and rejects non-numbers", () => {
    expect(clampBreakpoint("500")).toBe(500);
    expect(clampBreakpoint(100)).toBe(MIN_BREAKPOINT);
    expect(clampBreakpoint(99999)).toBe(MAX_BREAKPOINT);
    expect(clampBreakpoint(412.6)).toBe(413);
    expect(clampBreakpoint("")).toBeNull();
    expect(clampBreakpoint("abc")).toBeNull();
    expect(clampBreakpoint(-5)).toBeNull();
  });
});

describe("breakpointsLayout (#263)", () => {
  it("one shared scale fits every frame across the canvas, gaps included", () => {
    const widths = [390, 834, 1440];
    const l = breakpointsLayout(widths, 1200, 700, 16);
    expect(l.scale).toBeCloseTo((1200 - 32) / 2664, 3);
    expect(l.scale).toBeLessThanOrEqual((1200 - 32) / 2664);
    const used = l.frames.reduce((a, f) => a + parseFloat(f.box.width), 0) + 32;
    expect(used).toBeLessThanOrEqual(1200);
    // Each iframe keeps its real width, so media queries see 390 / 834 / 1440.
    expect(l.frames.map((f) => f.frame.width)).toEqual(["390px", "834px", "1440px"]);
    expect(l.frames[0]!.frame.transform).toBe(`scale(${l.scale})`);
    // Proportions hold: the desktop box is ~3.7× the phone box.
    expect(parseFloat(l.frames[2]!.box.width) / parseFloat(l.frames[0]!.box.width)).toBeCloseTo(1440 / 390, 1);
  });

  it("fills the canvas height: the logical height is the height divided by the scale", () => {
    const l = breakpointsLayout([390, 834, 1440], 1200, 700, 16);
    expect(parseFloat(l.frames[0]!.frame.height)).toBeCloseTo(700 / l.scale, 0);
    expect(parseFloat(l.frames[0]!.box.height)).toBeLessThanOrEqual(700);
    expect(parseFloat(l.frames[0]!.box.height)).toBeGreaterThan(695);
  });

  it("never scales up and drops the transform at 100%", () => {
    const l = breakpointsLayout([390, 834], 4000, 800);
    expect(l.scale).toBe(1);
    expect(l.frames[1]).toEqual({
      width: 834,
      box: { width: "834px", height: "800px" },
      frame: { width: "834px", height: "800px" },
    });
  });

  it("an unmeasured canvas lays out at 100% with a default height", () => {
    const l = breakpointsLayout([390], 0, 0);
    expect(l.scale).toBe(1);
    expect(l.frames[0]!.frame.height).toBe("600px");
  });
});
