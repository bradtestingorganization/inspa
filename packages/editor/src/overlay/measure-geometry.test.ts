import type { MarkBox } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { buildTree } from "./hit.js";
import { lineOnScreen, measureLabel, measurePair, measuring, nodeIndex, tokenName } from "./measure-geometry.js";
import type { ElementRef } from "./selection.js";

const box = (src: string, x: number, y: number, width: number, height: number): MarkBox => ({ src, x, y, width, height }) as MarkBox;

// A row (the parent) with two pills in it, 12 px apart, 8 px in from the row's left edge.
const tree = buildTree([box("Row.tsx:1:1", 0, 0, 300, 40), box("Pill.tsx:2:1", 8, 10, 60, 20), box("Pill.tsx:2:1", 80, 10, 60, 20)]);

const ref = (src: string, nth: number, x: number, y: number, width: number, height: number, frameId = "f1"): ElementRef => ({
  frameId,
  src,
  nth,
  box: { x, y, width, height },
  name: "StatusPill",
  isComponent: true,
});

const first = ref("Pill.tsx:2:1", 0, 8, 10, 60, 20);
const second = ref("Pill.tsx:2:1", 1, 80, 10, 60, 20);

describe("measuring", () => {
  const base = { alt: true, simple: false, interact: false, selection: [first] };
  it("is on with ⌥ held and one element selected", () => {
    expect(measuring(base)).toBe(true);
  });
  it("is off when ⌥ is released, in Simple, in Interact, with nothing or several selected", () => {
    expect(measuring({ ...base, alt: false })).toBe(false);
    expect(measuring({ ...base, simple: true })).toBe(false);
    expect(measuring({ ...base, interact: true })).toBe(false);
    expect(measuring({ ...base, selection: [] })).toBe(false);
    expect(measuring({ ...base, selection: [first, second] })).toBe(false);
  });
});

describe("measurePair", () => {
  it("measures to the hovered element when it is another element in the same frame (a gap)", () => {
    expect(measurePair(tree, first, second)).toEqual({ from: { left: 8, top: 10, width: 60, height: 20 }, to: { left: 80, top: 10, width: 60, height: 20 } });
  });
  it("measures to the parent's edges when nothing else is hovered (an inset)", () => {
    const parent = { left: 0, top: 0, width: 300, height: 40 };
    expect(measurePair(tree, first, null)?.to).toEqual(parent);
    // Hovering the selection itself is the same as nothing else hovered.
    expect(measurePair(tree, first, first)?.to).toEqual(parent);
    // The second pill finds its own node (its nth), and so the same parent.
    expect(measurePair(tree, second, null)?.to).toEqual(parent);
  });
  it("ignores a hover in another frame, and has nothing for a root or before the tree arrives", () => {
    expect(measurePair(tree, first, ref("Pill.tsx:2:1", 1, 80, 10, 60, 20, "f2"))?.to).toEqual({ left: 0, top: 0, width: 300, height: 40 });
    expect(measurePair(tree, ref("Row.tsx:1:1", 0, 0, 0, 300, 40), null)).toBeNull();
    expect(measurePair(undefined, first, null)).toBeNull();
  });
  it("finds an element by source and nth", () => {
    expect(nodeIndex(tree, "Pill.tsx:2:1", 1)).toBe(2);
    expect(nodeIndex(tree, "Pill.tsx:2:1", 2)).toBe(-1);
  });
});

describe("measureLabel", () => {
  it("shows px, then the token when the distance equals one", () => {
    expect(measureLabel({ px: 12, token: "--space-3" })).toBe("12 · space-3");
    expect(tokenName("space-3")).toBe("space-3");
  });
  it("shows only px for an off-scale value, rounded to 2 decimals", () => {
    expect(measureLabel({ px: 13 })).toBe("13");
    expect(measureLabel({ px: 13.3333 })).toBe("13.33");
  });
});

describe("lineOnScreen", () => {
  it("puts frame px on the screen through the frame's place and the camera, at any zoom", () => {
    const l = { x1: 68, y1: 20, x2: 80, y2: 20 };
    expect(lineOnScreen(l, { camera: { x: 0, y: 0, zoom: 1 }, frame: { x: 100, y: 50 } })).toEqual({ x1: 168, y1: 70, x2: 180, y2: 70 });
    expect(lineOnScreen(l, { camera: { x: 10, y: 20, zoom: 0.25 }, frame: { x: 100, y: 40 } })).toEqual({ x1: 52, y1: 35, x2: 55, y2: 35 });
    expect(lineOnScreen(l, { camera: { x: 0, y: 0, zoom: 2 }, frame: { x: 0, y: 0 } })).toEqual({ x1: 136, y1: 40, x2: 160, y2: 40 });
  });
});
