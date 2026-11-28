import { describe, expect, it } from "vitest";
import {
  baseStep,
  changeLabel,
  changesFor,
  cursorFor,
  dragValue,
  flowAxis,
  handleLayout,
  hitTest,
  insertionIndex,
  parseLength,
  reorderMove,
  snapSize,
  snapSpacing,
  spacingScale,
  type BoxModel,
  type DragStart,
} from "../src/overlay/design.js";

const sides = (n: number) => ({ top: n, right: n, bottom: n, left: n });
const box: BoxModel = { left: 100, top: 100, width: 200, height: 80, padding: { top: 8, right: 16, bottom: 8, left: 16 }, margin: sides(0) };
const scale = spacingScale([
  ["--space-1", "4px"],
  ["--space-2", "8px"],
  ["--space-3", "12px"],
  ["--space-4", "16px"],
  ["--space-5", "24px"],
  ["--space-6", "2rem"],
  ["--color-accent", "#fff"],
  ["--space-x", "auto"],
]);

describe("handle hit-testing", () => {
  const layout = handleLayout(box);

  it("places one of each handle", () => {
    expect(layout.map((h) => h.handle).sort()).toEqual(
      [
        "margin-bottom", "margin-left", "margin-right", "margin-top",
        "padding-bottom", "padding-left", "padding-right", "padding-top",
        "resize-e", "resize-n", "resize-ne", "resize-nw", "resize-s", "resize-se", "resize-sw", "resize-w",
      ].sort(),
    );
  });

  it("finds corners, edges, padding and margin knobs", () => {
    expect(hitTest(layout, 300, 180)).toBe("resize-se");
    expect(hitTest(layout, 101, 101)).toBe("resize-nw");
    expect(hitTest(layout, 300, 120)).toBe("resize-e"); // right edge, away from its middle
    expect(hitTest(layout, 150, 180)).toBe("resize-s"); // bottom edge, away from the padding knob
    // padding-left knob: centred in the 16px band (x = 108), vertically centred (y = 140)
    expect(hitTest(layout, 108, 140)).toBe("padding-left");
    expect(hitTest(layout, 292, 140)).toBe("padding-right");
    // padding-top band is 8px, so the knob sits at the minimum inset (8px)
    expect(hitTest(layout, 200, 108)).toBe("padding-top");
    // margin is 0: the knob still sits 8px outside the border
    expect(hitTest(layout, 92, 140)).toBe("margin-left");
    expect(hitTest(layout, 200, 92)).toBe("margin-top");
  });

  it("returns null away from every handle (the element body)", () => {
    expect(hitTest(layout, 160, 130)).toBeNull();
    expect(hitTest(layout, 20, 20)).toBeNull();
  });

  it("prefers the padding knob over the edge strip it overlaps", () => {
    const thin = handleLayout({ ...box, padding: sides(0) });
    expect(hitTest(thin, 103, 140)).toBe("padding-left");
    expect(hitTest(thin, 100, 110)).toBe("resize-w");
  });

  it("maps handles to cursors", () => {
    expect(cursorFor("resize-se")).toBe("se-resize");
    expect(cursorFor("padding-left")).toBe("ew-resize");
    expect(cursorFor("margin-top")).toBe("ns-resize");
  });
});

describe("drag math", () => {
  const start: DragStart = { width: 200, height: 80, padding: { top: 8, right: 16, bottom: 8, left: 16 }, margin: sides(0) };

  it("resizes from edges and corners", () => {
    expect(dragValue("resize-e", start, 20, 5)).toEqual({ width: 220 });
    expect(dragValue("resize-w", start, 20, 5)).toEqual({ width: 180 });
    expect(dragValue("resize-n", start, 0, -10)).toEqual({ height: 90 });
    expect(dragValue("resize-se", start, 10, 10)).toEqual({ width: 210, height: 90 });
    expect(dragValue("resize-e", start, -500, 0)).toEqual({ width: 0 });
  });

  it("grows padding inward and margin outward", () => {
    expect(dragValue("padding-left", start, 8, 0)).toEqual({ value: 24 });
    expect(dragValue("padding-right", start, 8, 0)).toEqual({ value: 8 });
    expect(dragValue("padding-top", start, 0, 4)).toEqual({ value: 12 });
    expect(dragValue("padding-bottom", start, 0, -4)).toEqual({ value: 12 });
    expect(dragValue("margin-left", start, -12, 0)).toEqual({ value: 12 });
    expect(dragValue("margin-bottom", start, 0, 16)).toEqual({ value: 16 });
    expect(dragValue("padding-left", start, -100, 0)).toEqual({ value: 0 });
  });
});

describe("snap to tokens", () => {
  it("reads the --space-* scale, px and rem, sorted", () => {
    expect(scale.map((t) => `${t.name}=${t.px}`)).toEqual([
      "--space-1=4", "--space-2=8", "--space-3=12", "--space-4=16", "--space-5=24", "--space-6=32",
    ]);
    expect(parseLength("1.5rem")).toBe(24);
    expect(parseLength("0")).toBe(0);
    expect(parseLength("auto")).toBeNull();
    expect(baseStep(scale)).toBe(4);
    expect(baseStep([])).toBe(4);
  });

  it("snaps spacing to the nearest token, or 0", () => {
    expect(snapSpacing(15, scale)).toEqual({ px: 16, value: "var(--space-4)", token: "--space-4", offSystem: false });
    expect(snapSpacing(21, scale)).toMatchObject({ token: "--space-5", px: 24 });
    expect(snapSpacing(1.5, scale)).toEqual({ px: 0, value: "0", offSystem: false });
    expect(snapSpacing(100, scale)).toMatchObject({ token: "--space-6" });
  });

  it("Shift (free) keeps whole px and marks it off-system unless it lands on a token", () => {
    expect(snapSpacing(13.4, scale, true)).toEqual({ px: 13, value: "13px", offSystem: true });
    expect(snapSpacing(16.2, scale, true)).toMatchObject({ token: "--space-4", offSystem: false });
  });

  it("snaps sizes to the base grid, plain px", () => {
    expect(snapSize(181, scale)).toEqual({ px: 180, value: "180px", offSystem: false });
    expect(snapSize(181, scale, true)).toEqual({ px: 181, value: "181px", offSystem: true });
    expect(snapSize(184, scale, true).offSystem).toBe(false);
  });

  it("labels the value while dragging", () => {
    expect(changeLabel("padding-left", snapSpacing(16, scale))).toBe("padding-left · --space-4 · 16px");
    expect(changeLabel("padding-left", snapSpacing(13, scale, true))).toBe("padding-left · 13px · off-system");
    expect(changeLabel("width", snapSize(180, scale))).toBe("width · 180px");
  });

  it("builds the style changes for a handle, one side or all sides (Alt)", () => {
    expect(changesFor("padding-left", { value: 23 }, scale)).toEqual({
      changes: [{ prop: "padding-left", value: "var(--space-5)", token: "--space-5" }],
      label: "padding-left · --space-5 · 24px",
    });
    expect(changesFor("padding-left", { value: 23 }, scale, { all: true }).changes).toEqual([
      { prop: "padding", value: "var(--space-5)", token: "--space-5" },
    ]);
    expect(changesFor("margin-top", { value: 7 }, scale, { free: true }).changes).toEqual([
      { prop: "margin-top", value: "7px", offSystem: true },
    ]);
    expect(changesFor("resize-se", { width: 201, height: 79 }, scale)).toEqual({
      changes: [
        { prop: "width", value: "200px" },
        { prop: "height", value: "80px" },
      ],
      label: "width · 200px  height · 80px",
    });
  });
});

describe("reorder", () => {
  it("only flex and grid parents can reorder", () => {
    expect(flowAxis({ display: "flex" })).toBe("x");
    expect(flowAxis({ display: "inline-flex", flexDirection: "column-reverse" })).toBe("y");
    expect(flowAxis({ display: "grid" })).toBe("grid");
    expect(flowAxis({ display: "block" })).toBeNull();
  });

  const row = [0, 1, 2].map((i) => ({ x: i * 100, y: 0, width: 80, height: 30 }));

  it("finds the insertion index along an axis", () => {
    expect(insertionIndex(row, { x: 10, y: 10 }, "x")).toBe(0);
    expect(insertionIndex(row, { x: 150, y: 10 }, "x")).toBe(2);
    expect(insertionIndex(row, { x: 999, y: 10 }, "x")).toBe(3);
    const col = row.map((r, i) => ({ ...r, x: 0, y: i * 40 }));
    expect(insertionIndex(col, { x: 0, y: 50 }, "y")).toBe(1);
  });

  it("reads a grid row by row", () => {
    const grid = [
      { x: 0, y: 0, width: 50, height: 50 },
      { x: 60, y: 0, width: 50, height: 50 },
      { x: 0, y: 60, width: 50, height: 50 },
      { x: 60, y: 60, width: 50, height: 50 },
    ];
    expect(insertionIndex(grid, { x: 20, y: 80 }, "grid")).toBe(2);
    expect(insertionIndex(grid, { x: 70, y: 80 }, "grid")).toBe(3);
    expect(insertionIndex(grid, { x: 100, y: 80 }, "grid")).toBe(4);
    expect(insertionIndex(grid, { x: 5, y: 10 }, "grid")).toBe(0);
  });

  it("turns a drop into before/after a sibling, with the CSS order preview", () => {
    // Siblings A B C, dragging C (2) to the front.
    expect(reorderMove(3, 2, 0)).toEqual({ before: 0, order: [1, 2, 0] });
    // Dragging A (0) to the end: after C.
    expect(reorderMove(3, 0, 2)).toEqual({ after: 2, order: [2, 0, 1] });
    // Dragging A between B and C: before C.
    expect(reorderMove(3, 0, 1)).toEqual({ before: 2, order: [1, 0, 2] });
    // Dropped where it already is.
    expect(reorderMove(3, 1, 1)).toBeNull();
    expect(reorderMove(1, 0, 0)).toBeNull();
  });
});
