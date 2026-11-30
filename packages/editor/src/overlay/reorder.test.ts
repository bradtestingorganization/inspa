// OV-8 reorder (master doc › E06 Overlay): where a drag of a selected child drops among its siblings (`reorderDrop`).
import { describe, expect, it } from "vitest";
import { reorderDrop } from "./ReorderDrag.js";

const col = [
  { x: 0, y: 0, width: 100, height: 20 },
  { x: 0, y: 30, width: 100, height: 20 },
  { x: 0, y: 60, width: 100, height: 20 },
];
const row = [
  { x: 0, y: 0, width: 40, height: 20 },
  { x: 50, y: 0, width: 40, height: 20 },
  { x: 100, y: 0, width: 40, height: 20 },
];

describe("reorderDrop", () => {
  it("places a child of a column by y, with a horizontal line between the siblings", () => {
    // The first child dragged below the second one's middle lands after it.
    const d = reorderDrop(col, 0, 50, 45)!;
    expect(d.index).toBe(1);
    expect(d.target).toEqual({ i: 2, where: "before" });
    expect(d.line.vertical).toBe(false);
    expect(d.line.y).toBe(55);
    expect(d.line.length).toBe(100);
  });

  it("places a child of a row by x, with a vertical line", () => {
    const d = reorderDrop(row, 2, 10, 10)!;
    expect(d.index).toBe(0);
    expect(d.target).toEqual({ i: 0, where: "before" });
    expect(d.line.vertical).toBe(true);
    expect(d.line.x).toBe(0);
  });

  it("past the last sibling it goes after that one", () => {
    const d = reorderDrop(col, 0, 50, 200)!;
    expect(d.index).toBe(2);
    expect(d.target).toEqual({ i: 2, where: "after" });
  });

  it("a drop at its own place is a no-op (no target)", () => {
    expect(reorderDrop(col, 1, 50, 40)!.target).toBeNull();
    expect(reorderDrop(row, 0, 5, 10)!.target).toBeNull();
  });

  it("an only child has nowhere to go", () => {
    expect(reorderDrop([col[0]!], 0, 50, 50)).toBeNull();
  });
});
