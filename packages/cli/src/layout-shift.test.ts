import { describe, expect, it } from "vitest";
import { type LayoutBox, type LayoutCapture, layoutShift, layoutShiftMessage, LAYOUT_SCRIPT } from "./layout-shift.js";

// A 1000×800 frame: a header, and a row of three cells (the selection is in the middle one).
const base = (cells: [number, number, number], extra: LayoutBox[] = []): LayoutBox[] => {
  const [a, b, c] = cells;
  return [
    ["0", "header", 0, 0, 1000, 80],
    ["1", "main", 0, 80, 1000, 720],
    ["1/0", "div.row", 0, 80, 1000, 200],
    ["1/0/0", "div.cell", 0, 80, a, 200],
    ["1/0/0/0", "span.text", 0, 80, a, 20],
    ["1/0/1", "div.cell", a, 80, b, 200],
    ["1/0/1/0", "button.pill", a, 80, b, 40],
    ["1/0/2", "div.cell", a + b, 80, c, 200],
    ...extra,
  ];
};
const capture = (boxes: LayoutBox[], selection = ["1/0/1/0"]): LayoutCapture => ({ vw: 1000, vh: 800, boxes, selection });

describe("layoutShift", () => {
  it("counts the outermost elements outside the selection whose size changed, over the frame", () => {
    // The pill grew: its cell grew (an ancestor: left out), the other two cells shrank (outside: counted, their text not twice).
    const shift = layoutShift(capture(base([300, 400, 300])), capture(base([200, 600, 200])));
    expect(shift).toBeDefined();
    // Max of before/after area: two cells of 300×200 over 1000×800.
    expect(shift!.share).toBeCloseTo((300 * 200 * 2) / (1000 * 800));
    expect(shift!.elements).toEqual(["div.cell", "div.cell"]);
  });

  it("ignores pure moves and the selection's own subtree and ancestors", () => {
    // The selection grew taller: its cell, the row and main grew (ancestors); the header did not change.
    const before = capture(base([300, 400, 300]));
    const after = capture(base([300, 400, 300]).map((b): LayoutBox => (b[0] === "1/0/1/0" ? [b[0], b[1], b[2], b[3], b[4], 300] : b)));
    expect(layoutShift(before, after)).toEqual({ share: 0, elements: [] });
    // Everything moved down 50 px but kept its size: no shift.
    const moved = capture(base([300, 400, 300]).map((b): LayoutBox => [b[0], b[1], b[2], b[3] + 50, b[4], b[5]]));
    expect(layoutShift(before, moved)).toEqual({ share: 0, elements: [] });
  });

  it("counts only what changed in the frame", () => {
    // A footer below the fold grew: nothing in the frame changed.
    const below: LayoutBox = ["2", "footer", 0, 900, 1000, 100];
    expect(layoutShift(capture(base([300, 400, 300], [below])), capture(base([300, 400, 300], [["2", "footer", 0, 900, 1000, 400]])))).toEqual({
      share: 0,
      elements: [],
    });
    // A full-height sidebar grew taller because the page did: the part in the frame is the same.
    const side: LayoutBox = ["3", "aside.sidebar", 0, 0, 200, 1200];
    expect(layoutShift(capture(base([300, 400, 300], [side])), capture(base([300, 400, 300], [["3", "aside.sidebar", 0, 0, 200, 1500]])))).toEqual({
      share: 0,
      elements: [],
    });
    // A box crossing the fold that grew wider: only its part in the frame counts.
    const panel: LayoutBox = ["4", "div.panel", 0, 700, 400, 400];
    const shift = layoutShift(capture(base([300, 400, 300], [panel])), capture(base([300, 400, 300], [["4", "div.panel", 0, 700, 500, 400]])));
    expect(shift!.share).toBeCloseTo((500 * 100) / (1000 * 800));
    expect(shift!.elements).toEqual(["div.panel"]);
  });

  it("does not compare pages it can't: no selection, another viewport, or most elements not found again", () => {
    const b = base([300, 400, 300]);
    expect(layoutShift(capture(b, []), capture(b))).toBeUndefined();
    expect(layoutShift(capture(b), { ...capture(b), vw: 390 })).toBeUndefined();
    // The data had not loaded in the step's page: the row is not there yet.
    expect(layoutShift(capture(b), capture(b.slice(0, 2)))).toBeUndefined();
    // A path that now holds another element (tag or class differs) is not a match.
    const swapped = b.map((x): LayoutBox => (x[0].startsWith("1/0/2") || x[0] === "0" || x[0] === "1/0/0/0" ? [x[0], "p", x[2], x[3], 9, 9] : x));
    expect(layoutShift(capture(b), capture(swapped))).toBeUndefined();
  });

  it("says what changed in one line", () => {
    const msg = layoutShiftMessage({ share: 0.153, elements: ["td.cell", "td.cell", "th", "div.x"] });
    expect(msg).toBe("Layout shift outside the selection: 4 elements changed size, 15% of the frame (td.cell, td.cell, th, …).");
    expect(msg).not.toMatch(/\n/);
  });

  it("the page script is a function expression", () => {
    expect(() => new Function(`return ${LAYOUT_SCRIPT}`)()).not.toThrow();
  });
});
