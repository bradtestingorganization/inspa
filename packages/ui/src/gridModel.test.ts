import { describe, expect, it } from "vitest";
import {
  canConvert,
  convertChanges,
  formatSpan,
  formatTemplate,
  isGridDisplay,
  isGridParent,
  isUniform,
  parseBoxes,
  parseSpan,
  spanLimits,
  trackCount,
  visualColumns,
} from "./gridModel.js";

const TOKENS = [
  { name: "--space-2", value: "8px", file: "t.css" },
  { name: "--space-4", value: "16px", file: "t.css" },
];

describe("templates", () => {
  it("formats N equal columns, clamped to 1..12", () => {
    expect(formatTemplate(3)).toBe("repeat(3, minmax(0, 1fr))");
    expect(formatTemplate(0)).toBe("repeat(1, minmax(0, 1fr))");
    expect(formatTemplate(40)).toBe("repeat(12, minmax(0, 1fr))");
  });

  it("counts tracks in computed, repeat() and mixed templates", () => {
    expect(trackCount("200px 200px 200px")).toBe(3);
    expect(trackCount("repeat(4, minmax(0, 1fr))")).toBe(4);
    expect(trackCount("220px 1fr")).toBe(2);
    expect(trackCount("[full-start] 1fr repeat(2, 100px [col]) [full-end]")).toBe(3);
    expect(trackCount("repeat(2, 1fr 2fr)")).toBe(4);
    expect(trackCount("none")).toBe(0);
    expect(trackCount("")).toBe(0);
    expect(trackCount(undefined)).toBe(0);
  });

  it("can't tell auto-fill, subgrid or var() templates", () => {
    expect(trackCount("repeat(auto-fill, minmax(200px, 1fr))")).toBeNull();
    expect(trackCount("subgrid")).toBeNull();
    expect(trackCount("var(--cols)")).toBeNull();
  });

  it("knows the stepper's own form", () => {
    expect(isUniform(formatTemplate(3))).toBe(true);
    expect(isUniform("repeat(2, 1fr)")).toBe(true);
    expect(isUniform("200px 1fr")).toBe(false);
  });
});

describe("visual columns", () => {
  it("parses child boxes and drops bad entries", () => {
    expect(parseBoxes("0,0,100,20;x;110,0,100,20")).toEqual([
      { x: 0, y: 0, w: 100, h: 20 },
      { x: 110, y: 0, w: 100, h: 20 },
    ]);
    expect(parseBoxes(undefined)).toEqual([]);
  });

  it("counts the children in the first row", () => {
    // A row of 3 cards that wraps a 4th onto a second row.
    expect(visualColumns(parseBoxes("0,0,100,80;110,0,100,80;220,2,100,80;0,90,100,80"))).toBe(3);
    // A column stack.
    expect(visualColumns(parseBoxes("0,0,300,20;0,24,300,20;0,48,300,20"))).toBe(1);
    // Hidden (zero-size) children don't count; nothing visible → 1.
    expect(visualColumns(parseBoxes("0,0,0,0;10,0,100,20;120,0,100,20"))).toBe(2);
    expect(visualColumns([])).toBe(1);
  });
});

describe("span", () => {
  it("parses and formats spans", () => {
    expect(parseSpan("span 2")).toBe(2);
    expect(parseSpan("span 3 / span 3")).toBe(3);
    expect(parseSpan("1 / 3")).toBe(2);
    expect(parseSpan("auto")).toBe(1);
    expect(parseSpan(undefined)).toBe(1);
    expect(formatSpan(2)).toBe("span 2");
  });

  it("limits a child's span to its parent's columns", () => {
    expect(spanLimits({ "parent-grid-template-columns": "100px 100px 100px", "parent-grid-template-rows": "none" })).toEqual({ columns: 3, rows: 6 });
    expect(spanLimits({ "parent-grid-template-columns": "repeat(auto-fill, 100px)" }).columns).toBe(12);
    expect(spanLimits({ "parent-grid-template-columns": "1fr", "parent-grid-template-rows": "repeat(8, 40px)" })).toEqual({ columns: 1, rows: 8 });
  });
});

describe("display and Convert to grid", () => {
  it("tells grids and grid parents", () => {
    expect(isGridDisplay("grid")).toBe(true);
    expect(isGridDisplay("inline-grid")).toBe(true);
    expect(isGridDisplay("flex")).toBe(false);
    expect(isGridParent({ "parent-display": "grid" })).toBe(true);
    expect(isGridParent({ "parent-display": "block" })).toBe(false);
  });

  it("offers Convert to grid on block/flex containers with children", () => {
    expect(canConvert("flex", { "child-count": "3" })).toBe(true);
    expect(canConvert("block", { "child-count": "1" })).toBe(true);
    expect(canConvert("block", { "child-count": "0" })).toBe(false);
    expect(canConvert("inline", { "child-count": "3" })).toBe(false);
    expect(canConvert("grid", { "child-count": "3" })).toBe(false);
  });

  it("converts with the visual column count and the gap token, as one set of changes", () => {
    const computed = { display: "flex", gap: "16px", "child-count": "4", "child-boxes": "0,0,90,40;100,0,90,40;0,50,90,40;100,50,90,40" };
    expect(convertChanges(computed, TOKENS)).toEqual([
      { prop: "display", value: "grid" },
      { prop: "grid-template-columns", value: "repeat(2, minmax(0, 1fr))" },
      { prop: "gap", value: "var(--space-4)", token: "--space-4" },
    ]);
  });

  it("keeps an off-scale gap as is and writes none when there's no gap", () => {
    expect(convertChanges({ display: "flex", gap: "13px", "child-boxes": "0,0,10,10" }, TOKENS)[2]).toEqual({ prop: "gap", value: "13px" });
    expect(convertChanges({ display: "block", gap: "normal", "child-boxes": "0,0,10,10;0,12,10,10" }, TOKENS)).toEqual([
      { prop: "display", value: "grid" },
      { prop: "grid-template-columns", value: "repeat(1, minmax(0, 1fr))" },
    ]);
  });
});
