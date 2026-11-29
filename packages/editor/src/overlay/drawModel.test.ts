import { describe, expect, it } from "vitest";
import {
  addMark,
  arrowFrom,
  boxFrom,
  drawingChip,
  drawnMarks,
  drawSelection,
  elementAt,
  elementIn,
  EMPTY_DRAWING,
  hitTest,
  isClosed,
  MAX_MARKS,
  penFrom,
  redoMark,
  undoMark,
  type Mark,
} from "./drawModel.js";
import type { MarkBox } from "@inspa/protocol";

// The demo's invoices page, roughly: the page, the table, its header row and two header cells, a button.
const PAGE: MarkBox = { src: "src/billing/InvoicesPage.tsx:10:5", tag: "main", component: "InvoicesPage", x: 0, y: 0, width: 1280, height: 800 };
const TABLE: MarkBox = { src: "src/billing/InvoiceTable.tsx:12:5", tag: "table", component: "InvoiceTable", x: 40, y: 120, width: 800, height: 400 };
const HEAD: MarkBox = { src: "src/billing/InvoiceTable.tsx:14:9", tag: "tr", component: "InvoiceTable", x: 40, y: 120, width: 800, height: 40 };
const CUSTOMER: MarkBox = { src: "src/billing/InvoiceTable.tsx:15:11", tag: "th", component: "InvoiceTable", x: 40, y: 120, width: 200, height: 40 };
const AMOUNT: MarkBox = { src: "src/billing/InvoiceTable.tsx:16:11", tag: "th", component: "InvoiceTable", x: 240, y: 120, width: 120, height: 40 };
const BUTTON: MarkBox = {
  src: "src/ui/Button.tsx:5:3",
  usage: "src/billing/InvoicesPage.tsx:12:7",
  tag: "button",
  component: "Button",
  x: 1000,
  y: 40,
  width: 120,
  height: 36,
};
const BOXES = [PAGE, TABLE, HEAD, CUSTOMER, AMOUNT, BUTTON];

describe("elementAt (#734)", () => {
  it("is the innermost element under the point", () => {
    expect(elementAt({ x: 100, y: 140 }, BOXES)).toBe(CUSTOMER);
    expect(elementAt({ x: 300, y: 300 }, BOXES)).toBe(TABLE);
    expect(elementAt({ x: 1200, y: 700 }, BOXES)).toBe(PAGE);
    expect(elementAt({ x: 5000, y: 5000 }, BOXES)).toBeNull();
  });
});

describe("elementIn (#734)", () => {
  it("is the largest element mostly inside the box", () => {
    // A box around the Customer header cell, a little loose.
    expect(elementIn({ x: 34, y: 114, w: 212, h: 52 }, BOXES)).toBe(CUSTOMER);
    // Around both header cells: the cells fit, the row (800 wide) doesn't; the bigger cell wins.
    expect(elementIn({ x: 30, y: 110, w: 340, h: 60 }, BOXES)).toBe(CUSTOMER);
    // Around the whole header row.
    expect(elementIn({ x: 30, y: 110, w: 820, h: 60 }, BOXES)).toBe(HEAD);
  });

  it("falls back to the element under the centre when nothing fits inside", () => {
    expect(elementIn({ x: 400, y: 250, w: 50, h: 50 }, BOXES)).toBe(TABLE);
  });
});

describe("hitTest (#734)", () => {
  it("a box: the element drawn around", () => {
    expect(hitTest({ kind: "box", x: 990, y: 30, w: 140, h: 56 }, BOXES)).toBe(BUTTON);
  });

  it("a closed freehand stroke (a circle): the element drawn around", () => {
    const circle = Array.from({ length: 24 }, (_, i) => {
      const a = (i / 23) * 2 * Math.PI;
      return { x: 140 + 115 * Math.cos(a), y: 140 + 30 * Math.sin(a) };
    });
    expect(isClosed(circle)).toBe(true);
    expect(hitTest({ kind: "pen", points: circle }, BOXES)).toBe(CUSTOMER);
  });

  it("an open freehand stroke: the element under its middle", () => {
    const line = [
      { x: 250, y: 150 },
      { x: 300, y: 150 },
      { x: 350, y: 150 },
    ];
    expect(isClosed(line)).toBe(false);
    expect(hitTest({ kind: "pen", points: line }, BOXES)).toBe(AMOUNT);
  });

  it("an arrow: the element at its head", () => {
    expect(hitTest({ kind: "arrow", from: { x: 600, y: 700 }, to: { x: 1050, y: 60 } }, BOXES)).toBe(BUTTON);
    // Head on nothing: its tail.
    expect(hitTest({ kind: "arrow", from: { x: 100, y: 140 }, to: { x: 4000, y: 4000 } }, BOXES)).toBe(CUSTOMER);
  });

  it("a note: the element it was put on", () => {
    expect(hitTest({ kind: "note", at: { x: 300, y: 130 }, text: "bigger" }, BOXES)).toBe(AMOUNT);
  });
});

describe("drawnMarks (#734)", () => {
  it("numbers the marks and names each one's source location (a component instance at its call site)", () => {
    const marks: Mark[] = [
      { kind: "box", x: 34, y: 114, w: 212, h: 52 },
      { kind: "note", at: { x: 1010, y: 50 }, text: "make this primary" },
      { kind: "arrow", from: { x: 3000, y: 3000 }, to: { x: 3100, y: 3100 } },
    ];
    expect(drawnMarks(marks, BOXES)).toEqual([
      { n: 1, kind: "box", src: CUSTOMER.src, tag: "th", component: "InvoiceTable", rect: { x: 34, y: 114, width: 212, height: 52 } },
      { n: 2, kind: "note", text: "make this primary", src: BUTTON.usage, tag: "button", component: "Button", rect: { x: 1010, y: 50, width: 0, height: 0 } },
      { n: 3, kind: "arrow", rect: { x: 3000, y: 3000, width: 100, height: 100 } },
    ]);
  });

  it("gives the edit an element when nothing is selected, and a chip", () => {
    const d = drawnMarks(
      [
        { kind: "arrow", from: { x: 0, y: 900 }, to: { x: 4000, y: 4000 } },
        { kind: "box", x: 990, y: 30, w: 140, h: 56 },
      ],
      BOXES,
    );
    expect(drawSelection(d)).toEqual({ src: BUTTON.usage, component: "Button", tag: "button" });
    expect(drawSelection([])).toBeNull();
    expect(drawingChip(d, 2)).toBe("2 marks on <Button>");
    expect(drawingChip(null, 1)).toBe("1 mark");
  });
});

describe("gestures and undo / redo (#734)", () => {
  it("builds marks from drags; clicks make none", () => {
    expect(boxFrom({ x: 50, y: 60 }, { x: 10, y: 20 })).toEqual({ kind: "box", x: 10, y: 20, w: 40, h: 40 });
    expect(boxFrom({ x: 10, y: 10 }, { x: 12, y: 13 })).toBeNull();
    expect(arrowFrom({ x: 0, y: 0 }, { x: 2, y: 2 })).toBeNull();
    expect(
      penFrom([
        { x: 0, y: 0 },
        { x: 0.5, y: 0.5 },
      ]),
    ).toBeNull();
    expect(
      penFrom([
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 20, y: 0 },
      ]),
    ).toEqual({
      kind: "pen",
      points: [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
      ],
    });
  });

  it("undoes and redoes; a new mark drops the redo stack", () => {
    const a: Mark = { kind: "box", x: 0, y: 0, w: 10, h: 10 };
    const b: Mark = { kind: "note", at: { x: 1, y: 1 }, text: "x" };
    let s = addMark(addMark(EMPTY_DRAWING, a), b);
    s = undoMark(s);
    expect(s).toEqual({ marks: [a], undone: [b] });
    s = redoMark(s);
    expect(s).toEqual({ marks: [a, b], undone: [] });
    s = addMark(undoMark(s), a);
    expect(s).toEqual({ marks: [a, a], undone: [] });
    expect(undoMark(EMPTY_DRAWING)).toBe(EMPTY_DRAWING);
    expect(redoMark(EMPTY_DRAWING)).toBe(EMPTY_DRAWING);
  });

  it("caps the marks", () => {
    let s = EMPTY_DRAWING;
    for (let i = 0; i < MAX_MARKS + 5; i++) s = addMark(s, { kind: "box", x: i, y: 0, w: 10, h: 10 });
    expect(s.marks).toHaveLength(MAX_MARKS);
  });
});
