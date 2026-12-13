// OV-8 reorder (master doc › E06 Overlay): where a drag of a selected child drops among its siblings (`reorderDrop`).
import { describe, expect, it } from "vitest";
import { nthOf, reorderDrop, roomMessage } from "./ReorderDrag.js";
import { buildTree } from "./hit.js";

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

// OV-8 "neighbours make room" (#906): the message the drag posts to the frame, counted the way the overlay's
// `inspa:boxes` counts (`nth` = the nodes before with the same src).
describe("roomMessage", () => {
  const b = (src: string, x: number, y: number, w: number, h: number, usage?: string) => ({
    src,
    tag: "button",
    x,
    y,
    width: w,
    height: h,
    ...(usage ? { usage } : {}),
  });
  // A row with three tabs: two from one repeated src, one stamped with a call site.
  const tree = buildTree([
    b("Tabs.tsx:4:1", 0, 0, 300, 40),
    b("Tab.tsx:2:1", 0, 0, 90, 40),
    b("Tab.tsx:2:1", 100, 0, 90, 40),
    b("Tab.tsx:2:1", 200, 0, 90, 40, "Page.tsx:9:5"),
  ]);

  it("counts nth among the nodes with the same src", () => {
    expect([0, 1, 2, 3].map((i) => nthOf(tree, i))).toEqual([0, 0, 1, 2]);
  });

  it("names the dragged element and the target with their nth and side", () => {
    expect(roomMessage(tree, 3, { node: 1, where: "before" })).toEqual({
      type: "inspa:reorder-room",
      version: 1,
      src: "Tab.tsx:2:1",
      usage: "Page.tsx:9:5",
      nth: 2,
      target: { src: "Tab.tsx:2:1", nth: 0, where: "before" },
    });
  });

  it("drops the target to slide back, and says landed after a move", () => {
    const back = roomMessage(tree, 1, null);
    expect(back).not.toHaveProperty("target");
    expect(back).not.toHaveProperty("landed");
    expect(roomMessage(tree, 1, null, true)).toMatchObject({ src: "Tab.tsx:2:1", nth: 0, landed: true });
    expect(roomMessage(tree, 1, null, true)).not.toHaveProperty("target");
  });
});
