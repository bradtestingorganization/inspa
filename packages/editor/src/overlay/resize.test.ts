import { describe, expect, it } from "vitest";
import { axesOf, canResize, handleRects, hugChanges, HUG, isHug, resizeChanges, resizeLabel, resizeSize, SIZE_PROPS } from "./resize.js";

const start = { width: 120, height: 40 };

describe("resize (OV-7)", () => {
  it("an edge changes one axis, a corner both", () => {
    expect(resizeSize("e", start, 40, 99)).toEqual({ width: 160 });
    expect(resizeSize("s", start, 99, 8)).toEqual({ height: 48 });
    expect(resizeSize("w", start, -10, 0)).toEqual({ width: 130 });
    expect(resizeSize("n", start, 0, 10)).toEqual({ height: 30 });
    expect(resizeSize("se", start, 40, 8)).toEqual({ width: 160, height: 48 });
    expect(resizeSize("nw", start, 10, 10)).toEqual({ width: 110, height: 30 });
    expect(axesOf("ne")).toEqual(["width", "height"]);
    expect(axesOf("e")).toEqual(["width"]);
  });

  it("⌥ resizes from the centre: the opposite side moves too, so the change doubles", () => {
    expect(resizeSize("e", start, 20, 0, true)).toEqual({ width: 160 });
    expect(resizeSize("sw", start, -5, 4, true)).toEqual({ width: 130, height: 48 });
  });

  it("rounds to whole px and never goes below 0", () => {
    expect(resizeSize("e", start, 0.4, 0)).toEqual({ width: 120 });
    expect(resizeSize("e", start, -500, 0)).toEqual({ width: 0 });
  });

  it("a drag's end writes a fixed px size, only on the axes that changed", () => {
    expect(resizeChanges({ width: 160 }, start)).toEqual([{ prop: "width", value: "160px", from: "120px" }]);
    expect(resizeChanges({ width: 120, height: 48 }, start)).toEqual([{ prop: "height", value: "48px", from: "40px" }]);
    expect(resizeChanges({ width: 120 }, start)).toEqual([]);
  });

  it("double-clicking an edge goes back to Hug on its axis", () => {
    expect(hugChanges("e", start)).toEqual([{ prop: "width", value: HUG, from: "120px" }]);
    expect(hugChanges("n", start)).toEqual([{ prop: "height", value: "fit-content", from: "40px" }]);
    expect(hugChanges("se", start).map((c) => c.prop)).toEqual(["width", "height"]);
  });

  it("only ever produces size props", () => {
    const all = [
      ...resizeChanges(resizeSize("se", start, 7, 9, true), start),
      ...(["n", "e", "s", "w", "ne", "nw", "se", "sw"] as const).flatMap((e) => hugChanges(e, start)),
    ];
    expect(all.length).toBeGreaterThan(0);
    for (const c of all) expect(SIZE_PROPS).toContain(c.prop);
  });

  it("Hug is no authored size or a content keyword", () => {
    expect(isHug(undefined)).toBe(true);
    expect(isHug("")).toBe(true);
    expect(isHug("auto")).toBe(true);
    expect(isHug("fit-content")).toBe(true);
    expect(isHug("120px")).toBe(false);
    expect(isHug("100%")).toBe(false);
  });

  it("the label reads W Hug → 160, the start px when fixed, and plain words in Simple", () => {
    expect(resizeLabel({ width: 160 }, start, { width: true })).toBe("W Hug → 160");
    expect(resizeLabel({ width: 160 }, start, {})).toBe("W 120 → 160");
    expect(resizeLabel({ width: 160, height: 48 }, start, { height: true })).toBe("W 120 → 160 · H Hug → 48");
    expect(resizeLabel({ width: 160 }, start, { width: true }, true)).toBe("Width 160");
  });

  it("handles sit on the corners and along the edges of the box on the screen", () => {
    const rs = handleRects({ x: 100, y: 50, width: 200, height: 40 });
    const by = Object.fromEntries(rs.map((r) => [r.edge, r]));
    expect(rs).toHaveLength(8);
    expect(by.se!.x + by.se!.width / 2).toBe(300);
    expect(by.se!.y + by.se!.height / 2).toBe(90);
    expect(by.e!.x + by.e!.width / 2).toBe(300);
    expect(by.e!.y).toBeGreaterThan(50);
    expect(by.e!.y + by.e!.height).toBeLessThan(90);
    expect(by.n!.y + by.n!.height / 2).toBe(50);
  });
});

describe("canResize (OV-2: handles only where the element can be resized)", () => {
  it("a block, flex or inline-block element can be resized; with no styles yet it can too", () => {
    for (const display of ["block", "flex", "inline-block", "inline-flex", "grid", "table-cell"]) expect(canResize({ display }, "div")).toBe(true);
    expect(canResize(undefined)).toBe(true);
    expect(canResize({}, "span")).toBe(true);
  });
  it("inline text, contents and none can't", () => {
    expect(canResize({ display: "inline" }, "span")).toBe(false);
    expect(canResize({ display: "inline" })).toBe(false);
    expect(canResize({ display: "contents" }, "div")).toBe(false);
    expect(canResize({ display: "none" }, "div")).toBe(false);
  });
  it("an inline image or field still takes a width", () => {
    expect(canResize({ display: "inline" }, "img")).toBe(true);
    expect(canResize({ display: "inline" }, "input")).toBe(true);
    expect(canResize({ display: "contents" }, "img")).toBe(false);
  });
});
