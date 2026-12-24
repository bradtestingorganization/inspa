/** The section model (canvasModel.ts, the Canvas grouping docs page): drop to join, drag out to leave, hug or grow, resize, move. */
import { describe, expect, it } from "vitest";
import { parseDoc, type Screen, sectionsOf } from "./canvasModel.js";
import type { ScratchItem } from "./scratchModel.js";

const scr = (id: string, x: number, y = 0): Screen => ({ id, route: `/${id}`, viewport: "desktop", x, y, w: 1000, h: 600 });
const note = (id: string, x: number, y: number): ScratchItem => ({ id, kind: "note", x, y, w: 300, h: 200, text: "" });

describe("sections: wrap, hug and the drop rule", () => {
  it("saved sections read back with their notes and hug, and stale or doubled ids are dropped", () => {
    const d = parseDoc({
      screens: [scr("a", 0)],
      scratch: [note("n1", 0, 0)],
      sections: [
        { id: "s1", name: "One", x: 0, y: 0, w: 10, h: 10, screens: ["a"], scratch: ["n1", "gone"], hug: true },
        { id: "s2", name: "Two", x: 0, y: 0, w: 10, h: 10, screens: ["a"], scratch: ["n1"], hug: "yes" },
      ],
    });
    expect(sectionsOf(d).map((s) => [s.screens, s.scratch, s.hug])).toEqual([
      [["a"], ["n1"], true],
      [[], undefined, undefined],
    ]);
  });
});
