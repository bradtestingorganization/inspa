// V3-09 T-RN-04: Changed-region boxes for the ink ripple: union per frame, at most 3, in canvas space;
// none for a run with no visual change.
import { describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import type { ElementRef } from "../overlay/selection.js";
import { MAX_RIPPLES_PER_FRAME, rippleBoxes } from "./ripple.js";
import type { Run } from "./store.js";

const frames: Frame[] = [
  { id: "f1", name: "Home", route: "/", src: "/", x: 100, y: 50, w: 800, h: 600 },
  { id: "f2", name: "Detail", route: "/detail", src: "/detail", x: 1000, y: 50, w: 800, h: 600 },
];

const box = (frameId: string, src: string, x: number, y: number, width: number, height: number, nth = 0): ElementRef => ({
  frameId,
  src,
  nth,
  box: { x, y, width, height },
  name: "div",
  isComponent: false,
});

const landed = (overrides: Partial<Run> = {}): Run => ({
  id: "r1",
  prompt: "Tighten rows",
  state: "landed",
  by: "you",
  at: 0,
  endedAt: 500,
  ...overrides,
});

describe("T-RN-04: rippleBoxes", () => {
  it("converts matching boxes to canvas space", () => {
    const r = landed({ src: "src/Table.tsx:10:4" });
    const out = rippleBoxes(r, frames, [box("f1", "src/Table.tsx:10:4", 20, 30, 120, 40)]);
    expect(out).toEqual([{ key: "r1:f1:0", frameId: "f1", x: 120, y: 80, width: 120, height: 40 }]);
  });

  it("unions overlapping boxes on the same frame", () => {
    const r = landed({ src: "src/Table.tsx:10:4" });
    const out = rippleBoxes(r, frames, [box("f1", "src/Table.tsx:10:4", 10, 20, 50, 30, 0), box("f1", "src/Table.tsx:10:4", 40, 35, 60, 25, 1)]);
    expect(out).toEqual([{ key: "r1:f1:0", frameId: "f1", x: 110, y: 70, width: 90, height: 40 }]);
  });

  it("caps ripples per frame at 3 by unioning excess regions", () => {
    const r = landed({ changed: ["src/List.tsx"] });
    const els = [0, 1, 2, 3, 4].map((i) => box("f1", `src/List.tsx:${i + 1}:1`, i * 100, 0, 40, 20, i));
    const out = rippleBoxes(r, frames, els);
    expect(out.length).toBe(MAX_RIPPLES_PER_FRAME);
    expect(out.length).toBe(3);
    expect(out.every((b) => b.frameId === "f1")).toBe(true);
    // All 5 boxes [0..440] are covered.
    expect(out.at(-1)!.x + out.at(-1)!.width).toBe(100 + 440);
  });

  it("keeps ripples separated per frame", () => {
    const r = landed({ changed: ["src/Shared.tsx"] });
    const out = rippleBoxes(r, frames, [box("f1", "src/Shared.tsx:5:1", 10, 10, 50, 20), box("f2", "src/Shared.tsx:5:1", 20, 30, 60, 25)]);
    expect(out).toEqual([
      { key: "r1:f1:0", frameId: "f1", x: 110, y: 60, width: 50, height: 20 },
      { key: "r1:f2:0", frameId: "f2", x: 1020, y: 80, width: 60, height: 25 },
    ]);
  });

  it("returns none when a run made no visual change (no changed elements or no landed visual state)", () => {
    expect(rippleBoxes(landed({ file: "src/store/helpers.ts" }), frames, [])).toEqual([]);
    expect(rippleBoxes(landed({ src: "src/hooks/useData.ts:4:1" }), frames, [box("f1", "src/Other.tsx:1:1", 0, 0, 50, 50)])).toEqual([]);
    expect(rippleBoxes(landed({ state: "stopped", src: "src/Table.tsx:10:4" }), frames, [box("f1", "src/Table.tsx:10:4", 10, 10, 50, 20)])).toEqual([]);
  });
});
