import { describe, expect, it } from "vitest";
import type { Mark } from "@inspa/editor";
import { DRAFT_SIZE, type ScratchItem } from "./scratchModel.js";
import {
  addSketchMark,
  fitSketch,
  isClosedShape,
  nextSketchName,
  SKETCH_MARGIN,
  SKETCH_SIZE,
  SKETCH_START,
  sketchAt,
  sketchBlocks,
  sketchPrompt,
  sketchSummary,
  sketchToDraft,
  undoSketchMark,
} from "./sketchCanvasModel.js";

const sketch = (over: Partial<ScratchItem> = {}): ScratchItem => ({
  id: "k1",
  kind: "sketch",
  x: 0,
  y: 0,
  ...SKETCH_SIZE,
  name: "Settings",
  marks: [],
  ...over,
});
const box = (x: number, y: number, w: number, h: number): Mark => ({ kind: "box", x, y, w, h });
const circle = (cx: number, cy: number, r: number): Mark => ({
  kind: "pen",
  points: Array.from({ length: 25 }, (_, i) => ({ x: cx + r * Math.cos((i / 24) * 2 * Math.PI), y: cy + r * Math.sin((i / 24) * 2 * Math.PI) })),
});

describe("sketches on the empty canvas (H3)", () => {
  it("a stroke on empty canvas makes a 1200 × 760 sketch around where it started, keeping the mark in the sketch's coordinates", () => {
    const note: ScratchItem = { id: "n1", kind: "note", x: 0, y: 0, w: 320, h: 220, text: "" };
    const r = addSketchMark([note], null, {
      kind: "pen",
      points: [
        { x: 1000, y: 600 },
        { x: 1100, y: 640 },
      ],
    });
    expect(r.items).toHaveLength(2);
    const s = r.items.find((i) => i.id === r.id)!;
    expect(s).toMatchObject({ kind: "sketch", name: "Sketch 1", x: 1000 - SKETCH_START.x, y: 600 - SKETCH_START.y, ...SKETCH_SIZE });
    expect(s.marks).toEqual([
      {
        kind: "pen",
        points: [
          { x: SKETCH_START.x, y: SKETCH_START.y },
          { x: SKETCH_START.x + 100, y: SKETCH_START.y + 40 },
        ],
      },
    ]);
  });

  it("later marks in (or next to) a sketch belong to it, and the sketch grows to hold them", () => {
    const items = [sketch({ x: 100, y: 100 })];
    expect(sketchAt(items, { x: 90, y: 90 })?.id).toBe("k1");
    expect(sketchAt(items, { x: 100 + SKETCH_SIZE.w + 41, y: 200 })).toBeUndefined();
    // A box past the right edge: the sketch gets wider.
    const r = addSketchMark(items, "k1", box(100 + 1100, 200, 300, 100));
    const s = r.items[0]!;
    expect(r.id).toBe("k1");
    expect(s.marks).toEqual([box(1100, 100, 300, 100)]);
    expect(s.w).toBe(1100 + 300 + SKETCH_MARGIN);
    // A mark above its top: the sketch moves up and its marks move down by as much, so nothing moves on the canvas.
    const t = addSketchMark(r.items, "k1", box(150, 60, 50, 50)).items[0]!;
    expect(t.y).toBe(100 - (SKETCH_MARGIN + 40));
    expect(t.h).toBe(SKETCH_SIZE.h + SKETCH_MARGIN + 40);
    expect(t.marks![0]).toEqual(box(1100, 100 + SKETCH_MARGIN + 40, 300, 100));
    expect(t.marks![1]).toEqual(box(50, SKETCH_MARGIN, 50, 50));
  });

  it("fitSketch leaves a sketch alone when the mark already has room", () => {
    const s = sketch();
    expect(fitSketch(s, { x: 100, y: 100, w: 50, h: 50 })).toBe(s);
  });

  it("names new sketches Sketch 1, Sketch 2, … and ⌘Z takes back the last mark of the sketch last drawn in", () => {
    let items: ScratchItem[] = [];
    let r = addSketchMark(items, null, box(0, 0, 100, 100));
    items = r.items;
    expect(nextSketchName(items)).toBe("Sketch 2");
    r = addSketchMark(items, null, box(5000, 0, 100, 100));
    items = addSketchMark(r.items, r.id, box(5100, 50, 100, 100)).items;
    const second = r.id;
    const u = undoSketchMark(items, second);
    expect(u.id).toBe(second);
    expect(u.items.find((i) => i.id === second)!.marks).toHaveLength(1);
    // Nothing to take back from it any more: the last sketch with marks.
    const u2 = undoSketchMark(undoSketchMark(u.items, second).items, second);
    expect(u2.items.find((i) => i.kind === "sketch" && i.name === "Sketch 1")!.marks).toEqual([]);
    expect(undoSketchMark(u2.items).id).toBeNull();
  });

  it("closed shapes are boxes and strokes that end where they started; lines and arrows are not", () => {
    expect(isClosedShape(box(0, 0, 200, 100))).toBe(true);
    expect(isClosedShape(box(0, 0, 4, 100))).toBe(false);
    expect(isClosedShape(circle(300, 300, 80))).toBe(true);
    expect(
      isClosedShape({
        kind: "pen",
        points: [
          { x: 0, y: 0 },
          { x: 200, y: 4 },
          { x: 400, y: 0 },
        ],
      }),
    ).toBe(false);
    expect(isClosedShape({ kind: "arrow", from: { x: 0, y: 0 }, to: { x: 100, y: 100 } })).toBe(false);
    expect(
      sketchSummary(
        sketch({
          marks: [
            box(0, 0, 200, 100),
            circle(300, 300, 80),
            { kind: "note", at: { x: 10, y: 10 }, text: "hi" },
            { kind: "arrow", from: { x: 0, y: 0 }, to: { x: 9, y: 9 } },
          ],
        }),
      ),
    ).toEqual({
      marks: 4,
      boxes: 2,
      notes: 1,
      other: 1,
    });
  });

  it("turns closed shapes into a draft's blocks in the same places, named by the notes inside them", () => {
    const s = sketch({
      x: 300,
      y: 400,
      name: "Invoices",
      marks: [
        box(600, 380, 600, 380),
        { kind: "note", at: { x: 640, y: 420 }, text: "chart" },
        box(0, 0, 1200, 76),
        { kind: "note", at: { x: 20, y: 20 }, text: "header" },
        { kind: "note", at: { x: 30, y: 600 }, text: "loose" },
      ],
    });
    const blocks = sketchBlocks(s);
    const k = DRAFT_SIZE.w / SKETCH_SIZE.w;
    expect(blocks).toEqual([
      { id: "b1", label: "header", x: 0, y: 0, w: DRAFT_SIZE.w, h: Math.round(76 * (DRAFT_SIZE.h / SKETCH_SIZE.h)) },
      {
        id: "b2",
        label: "chart",
        x: Math.round(600 * k),
        y: Math.round(380 * (DRAFT_SIZE.h / SKETCH_SIZE.h)),
        w: DRAFT_SIZE.w - Math.round(600 * k),
        h: DRAFT_SIZE.h - Math.round(380 * (DRAFT_SIZE.h / SKETCH_SIZE.h)),
      },
    ]);
    const d = sketchToDraft(s);
    expect(d).toMatchObject({ kind: "draft", x: 300, y: 400, ...DRAFT_SIZE, name: "Invoices", blocks });
  });

  it("Build's prompt is the draft's, then where each block is and what the notes and arrows say", () => {
    const s = sketch({
      name: "Invoices",
      marks: [
        box(0, 0, 1200, 76),
        { kind: "note", at: { x: 20, y: 20 }, text: "header" },
        box(0, 380, 600, 380),
        { kind: "note", at: { x: 900, y: 500 }, text: "a chart here" },
        { kind: "arrow", from: { x: 300, y: 500 }, to: { x: 300, y: 40 } },
        {
          kind: "pen",
          points: [
            { x: 0, y: 300 },
            { x: 600, y: 310 },
          ],
        },
      ],
    });
    expect(sketchPrompt(s)).toBe(
      "Invoices: a new screen with, from top to bottom: header. Use the app's existing components and tokens. It was sketched by hand on the canvas, as parts of the screen: " +
        "block 1 at 0% from the left and 0% from the top, 100% wide and 10% tall (“header”); " +
        "block 2 at 0% from the left and 50% from the top, 50% wide and 50% tall; " +
        "a note “a chart here” at 75% across, 66% down; " +
        "an arrow from block 2 to block 1; " +
        "1 other freehand stroke (lines, underlines or crossings-out).",
    );
    expect(sketchPrompt(sketch({ name: "Empty" }))).toBe("Empty: a new screen. Use the app's existing components and tokens.");
  });
});
