import { applySceneOps, emptyScene, type Layer, type Scene } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { duplicateOps } from "./arrange.js";
import { unionBox, stepOf, clickOps, eraseAt, eraseOver, type Gesture, type Held, type Look } from "./gesture.js";
import { lineEnds, preview, stickTo, straight, strokePath, withArrows } from "./stroke.js";

const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
const none: Held = { shift: false, alt: false, cmd: false };
const look: Look = { ink: "red", width: 2.5, filled: false, textSize: 14, noteColor: "yellow", noteSize: 1 };
const make = (...layers: object[]): Scene =>
  applySceneOps(
    emptyScene(),
    layers.map((l) => ({ op: "create", layer: { parent: null, ...l } as Layer })),
  );
const draw = (tool: "rect" | "ellipse" | "arrow" | "text" | "pencil", a: { x: number; y: number }): Gesture => ({
  kind: "draw",
  tool,
  id: "new",
  a,
  path: [a],
  snaps: { others: [] },
});
const after = (s: Scene, g: Gesture, p: { x: number; y: number }, held: Partial<Held> = {}, zoom = 1) =>
  preview(s, stepOf(s, g, p, { ...none, ...held }, zoom, look).ops);

describe("the eraser", () => {
  const s = make(
    { id: "screen", kind: "frame", name: "New screen", box: box(0, 0, 200, 200) },
    {
      id: "line",
      kind: "line",
      name: "Line",
      parent: "screen",
      box: box(50, 0, 1, 200),
      points: [
        [0, 0],
        [0, 200],
      ],
    },
    { id: "group", kind: "frame", name: "Group", box: box(300, 0, 100, 100) },
    { id: "in", kind: "rect", name: "Rectangle", parent: "group", box: box(0, 0, 100, 100), style: { stroke: { value: "red" } } },
  );
  const left = (g: Gesture) => Object.keys(after(s, g, { x: 0, y: 0 }).layers).sort();
  it("takes what it is pressed on: a drawn screen, or an empty shape by its middle, with the group it leaves empty", () => {
    expect(left(eraseAt(s, { x: 120, y: 100 }, 6))).toEqual(["group", "in"]);
    expect(left(eraseAt(s, { x: 350, y: 50 }, 6))).toEqual(["line", "screen"]);
  });
  it("a swipe that starts in a screen takes what is on it; one that comes in from outside takes the screen", () => {
    const within = { ...eraseAt(s, { x: 120, y: 100 }, 6), tap: null };
    eraseOver(s, within, { x: 50, y: 100 }, 6);
    eraseOver(s, within, { x: 20, y: 100 }, 6);
    expect(left(within)).toEqual(["group", "in", "screen"]);
    const into = eraseAt(s, { x: 250, y: 100 }, 6);
    eraseOver(s, into, { x: 180, y: 100 }, 6);
    expect(left(into)).toEqual(["group", "in"]);
  });
});

describe("drawing", () => {
  it("⇧ makes a square whichever way it is dragged, ⌥ draws from the middle", () => {
    const g = draw("rect", { x: 100, y: 100 });
    expect(after(emptyScene(), g, { x: 40, y: 130 }, { shift: true }).layers.new!.box).toEqual(box(40, 100, 60, 60));
    expect(after(emptyScene(), g, { x: 130, y: 120 }, { alt: true }).layers.new!.box).toEqual(box(70, 80, 60, 40));
  });
  it("snaps the corner in hand to what is beside it, and ⌘ doesn't", () => {
    const g = { ...draw("rect", { x: 0, y: 200 }), snaps: { others: [box(0, 0, 100, 50)] } } as Gesture;
    expect(after(emptyScene(), g, { x: 97, y: 260 }).layers.new!.box.w).toBe(100);
    expect(after(emptyScene(), g, { x: 97, y: 260 }, { cmd: true }).layers.new!.box.w).toBe(97);
  });
  it("⇧ turns an arrow in steps of 15°", () => {
    const s = after(emptyScene(), draw("arrow", { x: 0, y: 0 }), { x: 100, y: 5 }, { shift: true });
    expect(lineEnds(s, s.layers.new as never)[1].y).toBeCloseTo(0, 0);
  });
  it("lines and words are as big on screen from far away", () => {
    const far = after(emptyScene(), draw("ellipse", { x: 0, y: 0 }), { x: 90, y: 90 }, {}, 0.25).layers.new!;
    expect(far.style!.strokeWidth).toBe(10);
    expect(clickOps(emptyScene(), "text", { x: 0, y: 0 }, "t", 0.25, look)[0]).toMatchObject({ layer: { typeStyle: { value: "56px" } } });
  });
  it("a stroke is a curve through its points that ends where the pointer did", () => {
    expect(
      strokePath([
        [0, 0],
        [10, 10],
        [20, 0],
      ]),
    ).toBe("M0 0Q10 10 15 5L20 0");
    expect(strokePath([[3, 4]])).toBe("M3 4L3 4");
    expect(straight({ x: 0, y: 0 }, { x: 10, y: 0 }, 5)).toEqual([
      { x: 5, y: 0 },
      { x: 10, y: 0 },
    ]);
  });
});

describe("moving and resizing", () => {
  const s = make({ id: "r", kind: "rect", box: box(0, 0, 40, 40) });
  const move: Gesture = { kind: "move", ids: ["r"], a: { x: 5, y: 5 }, base: box(0, 0, 40, 40), from: null, copies: [], snaps: { others: [] } };
  it("the layer itself moves; ⇧ keeps it on one axis", () => {
    expect(after(s, move, { x: 55, y: 25 }).layers.r!.box).toEqual(box(50, 20, 40, 40));
    expect(after(s, move, { x: 55, y: 25 }, { shift: true }).layers.r!.box).toEqual(box(50, 0, 40, 40));
  });
  it("⌥ moves a copy, the same one on every frame, and the original stays", () => {
    const one = stepOf(s, move, { x: 55, y: 5 }, { ...none, alt: true }, 1, look);
    const two = stepOf(s, move, { x: 65, y: 5 }, { ...none, alt: true }, 1, look);
    expect(one.made).toEqual(two.made);
    const done = preview(s, two.ops);
    expect(done.layers.r!.box.x).toBe(0);
    expect(done.layers[two.made![0]!]!.box.x).toBe(60);
  });
  it("words grow from a corner and wrap from a side", () => {
    const t = make({ id: "t", kind: "text", text: "Hi", box: box(0, 0, 100, 20), sizing: { w: "hug", h: "hug" }, typeStyle: { value: "14px" } });
    const g = (handle: "se" | "e"): Gesture => ({
      kind: "resize",
      ids: ["t"],
      a: { x: 100, y: 20 },
      handle,
      base: box(0, 0, 100, 20),
      turned: 0,
      snaps: { others: [] },
    });
    expect(after(t, g("se"), { x: 200, y: 40 }).layers.t).toMatchObject({ box: { w: 200, h: 40 }, typeStyle: { value: "28px" }, sizing: { w: "hug" } });
    expect(after(t, g("e"), { x: 60, y: 20 }).layers.t).toMatchObject({ box: { w: 60 }, typeStyle: { value: "14px" }, sizing: { w: "fixed" } });
  });
});

describe("arrows that stick", () => {
  const two = make({ id: "a", kind: "rect", box: box(0, 0, 100, 100) }, { id: "b", kind: "ellipse", box: box(300, 0, 100, 100) });
  const joined = after(two, draw("arrow", { x: 50, y: 50 }), { x: 350, y: 50 });
  const ends = (s: Scene, id = "new") => lineEnds(s, s.layers[id] as never).map((p) => [Math.round(p.x), Math.round(p.y)]);

  it("sticks to what it is drawn between, and stops short of it", () => {
    expect(joined.layers.new).toMatchObject({ from: "a", to: "b" });
    expect(ends(joined)).toEqual([
      [106, 50],
      [294, 50],
    ]);
    expect(after(two, draw("arrow", { x: 50, y: 50 }), { x: 350, y: 50 }, { cmd: true }).layers.new).not.toHaveProperty("from");
  });
  it("follows what it sticks to, and lets go of it when moved away alone", () => {
    const moved = preview(joined, withArrows(joined, [{ op: "update", id: "b", patch: { box: box(300, 300, 100, 100) } }]));
    expect(ends(moved)[1]![1]).toBeGreaterThan(250);
    const l = joined.layers.new!;
    const off = applySceneOps(joined, withArrows(joined, [{ op: "update", id: "new", patch: { box: { ...l.box, y: 500 } } }]));
    expect(off.layers.new).not.toHaveProperty("from");
    expect(off.layers.new!.box.y).toBe(500);
  });
  it("a copy sticks to the copies, or to nothing", () => {
    const all = duplicateOps(joined, ["a", "b", "new"], { x: 0, y: 500 });
    const s = applySceneOps(joined, all.ops);
    expect(s.layers[all.ids[2]!]).toMatchObject({ from: all.ids[0], to: all.ids[1] });
    expect(duplicateOps(joined, ["new"]).ops[0]).not.toHaveProperty("layer.from");
  });
  it("an end in the middle of a drawn screen points at what is there", () => {
    const s = make({ id: "f", kind: "frame", box: box(0, 0, 400, 400) });
    expect(stickTo(s, { x: 200, y: 200 }, { x: 900, y: 0 }, 1)).toBeNull();
    expect(stickTo(s, { x: 395, y: 200 }, { x: 900, y: 0 }, 1)).toBe("f");
    expect(stickTo(s, { x: 395, y: 200 }, { x: 100, y: 100 }, 1)).toBeNull();
  });
  it("the box round two layers holds both", () => {
    expect(unionBox(two, ["a", "b"])).toEqual(box(0, 0, 400, 100));
  });
});

describe("dots", () => {
  const dot = (id: string, x: number) => ({ id, kind: "pencil", name: "Pencil", box: box(x, 0, 1, 1), points: [[0, 0]] });

  it("on top of each other go with one press of the eraser", () => {
    const s = make(dot("a", 0), dot("b", 2), dot("far", 50));
    expect(stepOf(s, eraseAt(s, { x: 6, y: 5 }, 10), { x: 6, y: 5 }, none, 1, look).ops.map((o) => "id" in o && o.id)).toEqual(["b", "a"]);
  });

  it("a click with a pen makes none", () => {
    for (const pen of ["pencil", "highlighter"] as const) expect(clickOps(emptyScene(), pen, { x: 0, y: 0 }, "new", 1, look)).toEqual([]);
  });
});
