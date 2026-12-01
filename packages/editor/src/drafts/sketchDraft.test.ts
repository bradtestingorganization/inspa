import { describe, expect, it } from "vitest";
import type { SketchMark } from "../overlay/sketch-marks.js";
import { hasBox, sketchDraftName, toSketchDraftMark, toSketchDraftMarks } from "./sketchDraft.js";

const mark = (kind: SketchMark["kind"], points: { x: number; y: number }[], text?: string): SketchMark => ({
  id: `m-${kind}`,
  kind,
  frameId: "f1",
  points,
  target: null,
  ...(text !== undefined ? { text } : {}),
});

describe("toSketchDraftMarks (P0-12 Make this)", () => {
  it("a ring is its bounding box, in the frame's px", () => {
    const ring = mark("ring", [
      { x: 40.4, y: 30 },
      { x: 240, y: 30.2 },
      { x: 240, y: 130 },
      { x: 40, y: 129.6 },
    ]);
    expect(toSketchDraftMark(ring)).toEqual({ kind: "box", x: 40, y: 30, w: 200, h: 100 });
  });

  it("an arrow keeps its tail and head, a scribble is a pen, a word is a note", () => {
    const out = toSketchDraftMarks([
      mark("arrow", [
        { x: 0, y: 0 },
        { x: 5, y: 5 },
        { x: 10, y: 20 },
      ]),
      mark("scribble", [
        { x: 1, y: 1 },
        { x: 2, y: 3 },
      ]),
      mark("word", [{ x: 7, y: 8 }], "  louder "),
    ]);
    expect(out).toEqual([
      { kind: "arrow", from: { x: 0, y: 0 }, to: { x: 10, y: 20 } },
      {
        kind: "pen",
        points: [
          { x: 1, y: 1 },
          { x: 2, y: 3 },
        ],
      },
      { kind: "note", at: { x: 7, y: 8 }, text: "louder" },
    ]);
  });

  it("drops what has nothing to give: an empty word, a flat ring, a one-point arrow", () => {
    expect(
      toSketchDraftMarks([
        mark("word", [{ x: 1, y: 1 }], " "),
        mark("ring", [
          { x: 0, y: 0 },
          { x: 50, y: 0 },
        ]),
        mark("arrow", [{ x: 1, y: 1 }]),
      ]),
    ).toEqual([]);
  });

  it("hasBox: only a ring with a size gives the route a box to lay out", () => {
    expect(
      hasBox([
        mark("arrow", [
          { x: 0, y: 0 },
          { x: 9, y: 9 },
        ]),
      ]),
    ).toBe(false);
    expect(
      hasBox([
        mark("ring", [
          { x: 0, y: 0 },
          { x: 9, y: 9 },
        ]),
      ]),
    ).toBe(true);
  });
});

describe("sketchDraftName", () => {
  it("is a draft folder name from the frame's name, with a suffix", () => {
    expect(sketchDraftName("Pricing page", "ab12")).toBe("pricing-page-ab12");
    expect(sketchDraftName("  /Invoices — Q4 ", "x")).toBe("invoices-q4-x");
    expect(sketchDraftName("", "zz")).toBe("sketch-zz");
    expect(sketchDraftName("A very long frame name that goes on and on", "k")).toMatch(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/);
  });
});
