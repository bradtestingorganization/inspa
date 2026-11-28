// Measure and redlines (#280): the pure math.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_GRID,
  gridColumns,
  matchSpacing,
  measureBoxes,
  readGridSpec,
  spacingLabel,
  spacingRegionAt,
} from "../src/overlay/measure.js";

const scale = [
  { name: "--space-1", px: 4 },
  { name: "--space-2", px: 8 },
  { name: "--space-3", px: 12 },
  { name: "--space-4", px: 16 },
  { name: "--space-5", px: 24 },
];
const zero = { top: 0, right: 0, bottom: 0, left: 0 };

describe("matchSpacing / spacingLabel", () => {
  it("names a value on the scale", () => {
    expect(matchSpacing(16, scale)).toEqual({ px: 16, token: "--space-4", offScale: false });
    expect(spacingLabel(matchSpacing(16, scale))).toBe("16px · --space-4");
  });
  it("tolerates sub-pixel layout", () => {
    expect(matchSpacing(11.6, scale).token).toBe("--space-3");
    expect(matchSpacing(12.000001, scale).px).toBe(12);
  });
  it("flags off-scale values with the nearest token", () => {
    expect(matchSpacing(13, scale)).toEqual({ px: 13, offScale: true, nearest: "--space-3" });
    expect(spacingLabel(matchSpacing(13, scale))).toBe("13px · off-scale (nearest: --space-3)");
    expect(matchSpacing(40, scale).nearest).toBe("--space-5");
  });
  it("0 is neither a token nor off-scale; no scale gives plain px", () => {
    expect(matchSpacing(0.2, scale)).toEqual({ px: 0, offScale: false });
    expect(spacingLabel(matchSpacing(13, []))).toBe("13px");
  });
});

describe("measureBoxes", () => {
  const a = { left: 100, top: 100, width: 100, height: 50 };
  it("measures the horizontal gap to a box on the right, at the middle of the overlap", () => {
    const [l, ...rest] = measureBoxes(a, { left: 216, top: 120, width: 50, height: 50 }, scale);
    expect(rest).toEqual([]);
    expect(l).toMatchObject({ side: "right", px: 16, token: "--space-4", x1: 200, x2: 216, y1: 135, y2: 135 });
  });
  it("measures the gap to a box on the left and above / below", () => {
    expect(measureBoxes(a, { left: 0, top: 100, width: 87, height: 50 }, scale)[0]).toMatchObject({ side: "left", px: 13, offScale: true, nearest: "--space-3" });
    expect(measureBoxes(a, { left: 100, top: 162, width: 100, height: 10 }, scale)[0]).toMatchObject({ side: "bottom", px: 12, token: "--space-3", y1: 150, y2: 162 });
    expect(measureBoxes(a, { left: 100, top: 0, width: 100, height: 92 }, scale)[0]).toMatchObject({ side: "top", px: 8, token: "--space-2" });
  });
  it("measures both axes for a diagonal neighbour", () => {
    const lines = measureBoxes(a, { left: 224, top: 174, width: 10, height: 10 }, scale);
    expect(lines.map((l) => [l.side, l.px])).toEqual([["right", 24], ["bottom", 24]]);
  });
  it("measures to each edge of a parent the selection sits in, skipping flush sides", () => {
    const parent = { left: 84, top: 76, width: 132, height: 74 };
    const lines = measureBoxes(a, parent, scale);
    expect(lines.map((l) => [l.side, l.px, l.token])).toEqual([
      ["top", 24, "--space-5"],
      ["right", 16, "--space-4"],
      ["left", 16, "--space-4"],
    ]);
  });
  it("measures from a container to a child inside it", () => {
    const child = { left: 108, top: 104, width: 50, height: 20 };
    expect(measureBoxes(a, child, scale).map((l) => [l.side, l.px])).toEqual([["top", 4], ["right", 42], ["bottom", 26], ["left", 8]]);
  });
  it("touching boxes have no distance", () => {
    expect(measureBoxes(a, { left: 200, top: 100, width: 10, height: 10 }, scale)).toEqual([]);
  });
});

describe("spacingRegionAt", () => {
  const el = {
    box: { left: 0, top: 0, width: 200, height: 100 },
    border: { top: 1, right: 1, bottom: 1, left: 1 },
    padding: { top: 12, right: 16, bottom: 12, left: 16 },
    gap: { row: 0, column: 8 },
    children: [
      { left: 17, top: 13, width: 80, height: 74 },
      { left: 105, top: 13, width: 78, height: 74 },
    ],
  };
  it("finds the padding side under the point", () => {
    expect(spacingRegionAt(el, 100, 5)).toEqual({ kind: "padding", side: "top", px: 12 });
    expect(spacingRegionAt(el, 100, 95)).toEqual({ kind: "padding", side: "bottom", px: 12 });
    expect(spacingRegionAt(el, 8, 50)).toEqual({ kind: "padding", side: "left", px: 16 });
    expect(spacingRegionAt(el, 190, 50)).toEqual({ kind: "padding", side: "right", px: 16 });
  });
  it("finds the gap between children, and nothing over a child or outside", () => {
    expect(spacingRegionAt(el, 101, 50)).toEqual({ kind: "gap", px: 8 });
    expect(spacingRegionAt(el, 50, 50)).toBeNull();
    expect(spacingRegionAt(el, 300, 50)).toBeNull();
    expect(spacingRegionAt(el, 0, 50)).toBeNull(); // the border
  });
  it("no padding and no gap: nothing", () => {
    expect(spacingRegionAt({ box: el.box, border: zero, padding: zero }, 5, 5)).toBeNull();
  });
});

describe("grid", () => {
  it("defaults to 12 columns, 24px gutter and margin, 8px baseline", () => {
    const spec = readGridSpec(() => "");
    expect(spec).toMatchObject({ ...DEFAULT_GRID, fromTokens: { columns: false, gutter: false, margin: false, baseline: false } });
  });
  it("reads the app's grid tokens; margin falls back to the gutter", () => {
    const tokens: Record<string, string> = { "--grid-columns": " 4", "--grid-gutter": "1rem", "--baseline": "4px" };
    const spec = readGridSpec((n) => tokens[n] ?? "");
    expect(spec).toMatchObject({ columns: 4, gutter: 16, margin: 16, baseline: 4, fromTokens: { columns: true, gutter: true, margin: false, baseline: true } });
  });
  it("ignores nonsense values", () => {
    const tokens: Record<string, string> = { "--grid-columns": "abc", "--baseline": "1px" };
    expect(readGridSpec((n) => tokens[n] ?? "")).toMatchObject({ columns: 12, baseline: 8 });
  });
  it("lays out columns across the width", () => {
    const cols = gridColumns(1000, { columns: 4, gutter: 20, margin: 20 });
    expect(cols).toEqual([
      { left: 20, width: 225 },
      { left: 265, width: 225 },
      { left: 510, width: 225 },
      { left: 755, width: 225 },
    ]);
    expect(gridColumns(100, { columns: 12, gutter: 24, margin: 24 })).toEqual([]);
  });
});
