import { describe, expect, it } from "vitest";
import type { MarkBox } from "@inspa/protocol";
import { boxesInside, marqueeResult, onSelected } from "./ElementMarquee.js";
import { buildTree, refOf } from "./hit.js";

const box = (src: string, x: number, y: number, width: number, height: number, extra: Partial<MarkBox> = {}): MarkBox => ({
  src,
  tag: "div",
  x,
  y,
  width,
  height,
  ...extra,
});

// A table with three rows; each row has a StatusPill instance.
const BOXES: MarkBox[] = [
  box("Table.tsx:1:1", 0, 0, 400, 300, { tag: "table", component: "InvoiceTable" }),
  box("Table.tsx:5:3", 0, 0, 400, 100, { tag: "tr", component: "InvoiceTable" }),
  box("StatusPill.tsx:3:10", 300, 40, 60, 20, { tag: "span", component: "StatusPill", usage: "Table.tsx:9:7" }),
  box("Table.tsx:5:3", 0, 100, 400, 100, { tag: "tr", component: "InvoiceTable" }),
  box("StatusPill.tsx:3:10", 300, 140, 60, 20, { tag: "span", component: "StatusPill", usage: "Table.tsx:9:7" }),
  box("Table.tsx:5:3", 0, 200, 400, 100, { tag: "tr", component: "InvoiceTable" }),
  box("StatusPill.tsx:3:10", 300, 240, 60, 20, { tag: "span", component: "StatusPill", usage: "Table.tsx:9:7" }),
];
const tree = buildTree(BOXES);
const ref = (i: number) => refOf("f1", tree, i);

describe("V3-03 OV-9 marquee", () => {
  it("a box over two pills holds both, not the rows around them", () => {
    expect(boxesInside(tree, 280, 30, 380, 170)).toEqual([2, 4]);
  });

  it("a plain drag replaces the selection with what the box holds", () => {
    expect(marqueeResult([ref(0)], [ref(2), ref(4)], false).map((e) => e.box.y)).toEqual([40, 140]);
  });

  it("a ⇧-drag adds to what was selected before the press, once each", () => {
    const out = marqueeResult([ref(2), ref(4)], [ref(4), ref(6)], true);
    expect(out.map((e) => e.box.y)).toEqual([40, 140, 240]);
  });

  it("a ⇧-drag on another frame starts over there", () => {
    const other = { ...ref(2), frameId: "f2" };
    expect(marqueeResult([other], [ref(4)], true).map((e) => e.frameId)).toEqual(["f1"]);
  });

  it("a press on the selected element (or inside it) is that element's drag, not a marquee", () => {
    const pill = ref(2);
    expect(onSelected(tree, pill, 310, 50)).toBe(true);
    // Blank row area next to it, and a different pill, are not.
    expect(onSelected(tree, pill, 20, 50)).toBe(false);
    expect(onSelected(tree, pill, 310, 150)).toBe(false);
  });
});
