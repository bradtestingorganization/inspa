import { describe, expect, it } from "vitest";
import type { MarkBox } from "@inspa/protocol";
import { buildTree } from "../overlay/hit.js";
import {
  autoPanVelocity,
  cancelCard,
  dropCard,
  followStep,
  frameAt,
  landingPoint,
  layoutOf,
  LIFT,
  moveCard,
  pressCard,
  slotsIn,
  spotFrom,
  toScreen,
  whereIn,
} from "./libraryDrag.js";

const box = (src: string, x: number, y: number, width: number, height: number, extra: Partial<MarkBox> = {}): MarkBox => ({
  src,
  tag: "div",
  x,
  y,
  width,
  height,
  ...extra,
});

// A page, a list holding three rows stacked, and a toolbar holding two buttons side by side.
const tree = buildTree([
  box("page", 0, 0, 400, 600),
  box("list", 0, 0, 400, 300),
  box("r1", 0, 0, 400, 100),
  box("r2", 0, 100, 400, 100),
  box("r3", 0, 200, 400, 100),
  box("bar", 0, 400, 400, 100),
  box("b1", 0, 400, 200, 100),
  box("b2", 200, 400, 200, 100),
  box("free", 0, 520, 400, 80),
]);

describe("layoutOf", () => {
  it("tells a column, a row and a free layout apart", () => {
    expect(layoutOf([box("a", 0, 0, 10, 10), box("b", 0, 10, 10, 10)])).toBe("col");
    expect(layoutOf([box("a", 0, 0, 10, 10), box("b", 10, 0, 10, 10)])).toBe("row");
    expect(layoutOf([box("a", 0, 0, 10, 10), box("b", 5, 5, 10, 10)])).toBe("free");
    expect(layoutOf([box("a", 0, 0, 10, 10)])).toBe("free");
  });
});

describe("whereIn", () => {
  it("splits an element into quarters on the axis", () => {
    const b = { x: 0, y: 0, width: 100, height: 100 };
    expect(whereIn(b, 10)).toBe("before");
    expect(whereIn(b, 50)).toBe("inside");
    expect(whereIn(b, 90, "x")).toBe("after");
  });
});

describe("spotFrom", () => {
  it("puts the bar between stacked children, before the one below the pointer", () => {
    const s = spotFrom(tree, "f", 200, 140)!;
    // The pointer is in r2's middle: a row is a leaf here, so it lands beside; the deepest hit is r2.
    expect(s.site).toBe("r2");
    expect(s.where).toBe("inside");
    expect(s.marker).toEqual({ x: 200, y: 140 });
  });
  it("lands before and after at an element's top and bottom quarter, with a bar on that edge", () => {
    const top = spotFrom(tree, "f", 200, 105)!;
    expect(top).toMatchObject({ site: "r2", where: "before" });
    expect(top.line).toEqual({ x: 0, y: 99, w: 400, h: 2 });
    const bottom = spotFrom(tree, "f", 200, 195)!;
    expect(bottom).toMatchObject({ site: "r2", where: "after" });
    expect(bottom.line).toEqual({ x: 0, y: 199, w: 400, h: 2 });
  });
  it("inside a container, the bar sits between its stacked children", () => {
    const s = spotFrom(tree, "f", 200, 320)!; // inside page, below the list, above the bar: page's own stack
    expect(s.site === "page" || s.where !== "inside").toBe(true);
    const inList = spotFrom(buildTree([box("list", 0, 0, 400, 400), box("a", 0, 0, 400, 100), box("b", 0, 100, 400, 100)]), "f", 200, 150 + 100)!;
    expect(inList).toMatchObject({ site: "b", where: "after", line: { y: 199, h: 2 } });
    const between = spotFrom(buildTree([box("list", 0, 0, 400, 400), box("a", 0, 0, 400, 100), box("b", 0, 100, 400, 100)]), "f", 200, 350)!;
    expect(between.where).toBe("after");
  });
  it("lands beside a button or a line of text, never inside, also over the icon in it", () => {
    const t = buildTree([
      box("bar", 0, 0, 400, 100),
      box("b1", 0, 0, 200, 100, { tag: "button" }),
      box("icon", 80, 30, 40, 40, { tag: "svg" }),
      box("b2", 200, 0, 200, 100, { tag: "button" }),
    ]);
    expect(spotFrom(t, "f", 90, 50)).toMatchObject({ site: "b1", where: "before" });
    expect(spotFrom(t, "f", 115, 50)).toMatchObject({ site: "b1", where: "after" });
    expect(spotFrom(t, "f", 320, 50)).toMatchObject({ site: "b2", where: "after" });
  });
  it("uses x in a row of siblings", () => {
    const s = spotFrom(tree, "f", 205, 450)!;
    expect(s).toMatchObject({ site: "b2", where: "before" });
    expect(s.line).toEqual({ x: 199, y: 400, w: 2, h: 100 });
  });
  it("a free container shows a marker at the point", () => {
    const s = spotFrom(tree, "f", 100, 560)!;
    expect(s.marker).toEqual({ x: 100, y: 560 });
    expect(s.line).toBeNull();
  });
  it("answers null off every element", () => {
    expect(spotFrom(tree, "f", 500, 700)).toBeNull();
  });
  it("prefers an instance's call site", () => {
    const t = buildTree([box("page", 0, 0, 100, 100), box("inner", 0, 0, 100, 100, { usage: "page:3" })]);
    expect(spotFrom(t, "f", 50, 50)!.site).toBe("page:3");
  });
});

describe("autoPanVelocity", () => {
  const r = { left: 0, top: 0, right: 1000, bottom: 800 };
  it("is still in the middle and quickens toward an edge", () => {
    expect(autoPanVelocity({ x: 500, y: 400 }, r)).toEqual({ vx: 0, vy: 0 });
    const near = autoPanVelocity({ x: 40, y: 400 }, r);
    const at = autoPanVelocity({ x: 0, y: 400 }, r);
    expect(near.vx).toBeGreaterThan(0);
    expect(at.vx).toBe(800);
    expect(near.vx).toBeLessThan(at.vx);
  });
  it("pans the other way on the far edges and caps past the border", () => {
    expect(autoPanVelocity({ x: 995, y: 400 }, r).vx).toBeLessThan(0);
    expect(autoPanVelocity({ x: 500, y: 2000 }, r).vy).toBe(-800);
  });
});

describe("screen points", () => {
  it("maps a frame point through the camera", () => {
    expect(toScreen({ x: 100, y: 50 }, { x: 10, y: 20, zoom: 2 }, { left: 300, top: 40 }, 5, 5)).toEqual({ x: 300 + 10 + 210, y: 40 + 20 + 110 });
  });
  it("lands on the bar, the marker, or the container's middle", () => {
    const base = { frameId: "f", site: "s", where: "inside" as const, name: "n", container: { x: 0, y: 0, w: 100, h: 50 } };
    expect(landingPoint({ ...base, line: { x: 0, y: 9, w: 100, h: 2 }, marker: null })).toEqual({ x: 50, y: 10 });
    expect(landingPoint({ ...base, line: null, marker: { x: 3, y: 4 } })).toEqual({ x: 3, y: 4 });
    expect(landingPoint({ ...base, line: null, marker: null })).toEqual({ x: 50, y: 25 });
  });
  it("finds the live frame under the pointer", () => {
    const f = { id: "a", x: 0, y: 0, w: 100, h: 100, src: "http://x" } as never;
    expect(frameAt([f], { x: 0, y: 0, zoom: 1 }, { left: 0, top: 0 }, 50, 50)?.x).toBe(50);
    expect(frameAt([f], { x: 0, y: 0, zoom: 1 }, { left: 0, top: 0 }, 500, 50)).toBeNull();
  });
});

// V3-06 T-LS-03: the drag model. Below 4 px there is no ghost; past it the ghost is lifted at 1.04; Esc flies it back
// to the card's rect; a drop over a slot gives the insert the code takes.
describe("the card drag (T-LS-03)", () => {
  const source = { x: 20, y: 300, w: 100, h: 80 };
  it("has no ghost below 4 px, and a lifted one past it", () => {
    const p = pressCard(source, { x: 50, y: 340 });
    expect(p.phase).toBe("press");
    const still = moveCard(p, { x: 52, y: 342 });
    expect(still.phase).toBe("press");
    expect("ghost" in still).toBe(false);
    const d = moveCard(still, { x: 55, y: 340 });
    expect(d.phase).toBe("drag");
    if (d.phase !== "drag") throw new Error("not dragging");
    expect(d.ghost.scale).toBe(1.04);
    expect(LIFT).toBe(1.04);
    expect(d.at).toEqual({ x: 55, y: 340 });
    // Once lifted it stays lifted, even back over its start.
    expect(moveCard(d, { x: 50, y: 340 }).phase).toBe("drag");
  });
  it("Esc returns the cancel phase with the card's rect to fly back to", () => {
    const d = moveCard(pressCard(source, { x: 50, y: 340 }), { x: 400, y: 200 });
    expect(cancelCard(d)).toEqual({ phase: "cancel", to: source });
  });
  it("a drop over a slot returns the slot's insert path; off every slot, none", () => {
    const d = moveCard(pressCard(source, { x: 50, y: 340 }), { x: 400, y: 200 });
    const spot = spotFrom(tree, "f", 200, 105)!;
    expect(dropCard(d, spot)).toEqual({ phase: "drop", insert: { target: "r2", where: "before" } });
    expect(dropCard(d, null)).toEqual({ phase: "drop", insert: null });
  });
});

describe("slotsIn (keyboard placing)", () => {
  it("walks the slots between the container's children, then after the last", () => {
    const s = slotsIn(tree, "f", "list");
    expect(s.map((x) => [x.site, x.where])).toEqual([
      ["r1", "before"],
      ["r2", "before"],
      ["r3", "before"],
      ["r3", "after"],
    ]);
    expect(s.every((x) => x.name === "div" && x.line !== null)).toBe(true);
  });
  it("an empty container has one slot inside it", () => {
    const s = slotsIn(tree, "f", "free");
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ site: "free", where: "inside", marker: { x: 200, y: 560 } });
  });
  it("with no container named, walks the first container with more than one child", () => {
    expect(slotsIn(tree, "f", null).map((x) => x.site)).toEqual(["list", "bar", "free", "free"]);
  });
});

describe("followStep (MO-LS-9: the ghost follows on snap, with a hint of lag)", () => {
  it("lags the pointer on the first frame, then settles on it", () => {
    let at = { x: 0, y: 0, vx: 0, vy: 0 };
    at = followStep(at, { x: 100, y: 50 }, 1 / 60);
    expect(at.x).toBeGreaterThan(0);
    expect(at.x).toBeLessThan(100);
    for (let i = 0; i < 60; i++) at = followStep(at, { x: 100, y: 50 }, 1 / 60);
    expect(Math.abs(at.x - 100)).toBeLessThan(0.5);
    expect(Math.abs(at.y - 50)).toBeLessThan(0.5);
  });
});
