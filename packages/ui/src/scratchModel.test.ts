/** Scratch on the canvas (Ink v8): notes, drafts, blocks and the Build prompt. */
import { describe, expect, it } from "vitest";
import { parseScratch } from "./scratchModel.js";

describe("scratchModel", () => {
  it("drops what isn't a note, a draft, an image or a sketch", () => {
    expect(parseScratch([{ id: "a", kind: "doodle", x: 0, y: 0, w: 1, h: 1 }, null, { id: "b", kind: "note", x: 0, y: 0, w: 1 }])).toEqual([]);
  });

  it("reads a sketch (H3) with its well-formed marks; an older layout without marks reads as an empty sketch", () => {
    const [s, t] = parseScratch([
      {
        id: "k1",
        kind: "sketch",
        x: 10,
        y: 20,
        w: 1200,
        h: 760,
        name: "Settings",
        marks: [
          { kind: "box", x: 40, y: 40, w: 300, h: 100 },
          { kind: "pen", points: [{ x: 1, y: 1 }] },
          { kind: "note", at: { x: 50, y: 50 }, text: "  table " },
          { kind: "arrow", from: { x: 0, y: 0 }, to: { x: 5, y: "x" } },
          { kind: "note", at: { x: 1, y: 1 }, text: "" },
        ],
      },
      { id: "k2", kind: "sketch", x: 0, y: 0, w: 1200, h: 760 },
    ]);
    expect(s).toEqual({
      id: "k1",
      kind: "sketch",
      x: 10,
      y: 20,
      w: 1200,
      h: 760,
      name: "Settings",
      marks: [
        { kind: "box", x: 40, y: 40, w: 300, h: 100 },
        { kind: "note", at: { x: 50, y: 50 }, text: "table" },
      ],
    });
    expect(t).toEqual({ id: "k2", kind: "sketch", x: 0, y: 0, w: 1200, h: 760, name: "Sketch", marks: [] });
  });
});
