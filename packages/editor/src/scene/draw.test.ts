import { describe, expect, it } from "vitest";
import { applySceneOps, emptyScene, type SceneOp } from "@inspa/protocol";
import {
  absOrigin,
  centreOf,
  createFor,
  dropTarget,
  flipsOf,
  frameAt,
  hitTest,
  moveOps,
  rectBetween,
  resizeBox,
  resizeOps,
  resizeTurned,
  rotateBy,
  rotateOps,
  turn,
  type Tool,
} from "./draw.js";

const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
// frame f (100,100 200x200) holding frame g (20,20 100x100, so 120..220 on the draft) holding rect r (10,10 30x30, so 130..160)
const scene = applySceneOps(emptyScene(), [
  { op: "create", layer: { id: "f", kind: "frame", parent: null, box: box(100, 100, 200, 200) } },
  { op: "create", layer: { id: "g", kind: "frame", parent: "f", box: box(20, 20, 100, 100) } },
  { op: "create", layer: { id: "r", kind: "rect", parent: "g", box: box(10, 10, 30, 30) } },
  { op: "create", layer: { id: "n", kind: "note", parent: null, box: box(400, 0, 50, 50), text: "x" } },
]);

describe("hit testing", () => {
  it("finds the topmost layer, children before their frame, in draft coordinates", () => {
    expect(absOrigin(scene, "r")).toEqual({ x: 130, y: 130 });
    expect(hitTest(scene, { x: 140, y: 140 })).toBe("r");
    expect(hitTest(scene, { x: 200, y: 200 })).toBe("g");
    expect(hitTest(scene, { x: 290, y: 290 })).toBe("f");
    expect(hitTest(scene, { x: 420, y: 20 })).toBe("n");
    expect(hitTest(scene, { x: 50, y: 50 })).toBeNull();
  });
  it("an empty shape is picked by its outline when something is behind it, and a line where it runs", () => {
    const s = applySceneOps(emptyScene(), [
      { op: "create", layer: { id: "o", kind: "ellipse", parent: null, box: box(0, 0, 100, 100), style: { stroke: { value: "red" } } } },
      {
        op: "create",
        layer: {
          id: "l",
          kind: "line",
          parent: null,
          box: box(200, 0, 100, 100),
          points: [
            [0, 0],
            [100, 100],
          ],
        },
      },
    ]);
    const at = (x: number, y: number, through: boolean) => hitTest(s, { x, y }, null, { x: 0, y: 0 }, 4, true, through);
    expect(at(50, 50, true)).toBeNull();
    expect(at(50, 50, false)).toBe("o");
    expect(at(1, 50, true)).toBe("o");
    expect(at(2, 2, true)).toBeNull();
    expect(at(252, 250 - 200, true)).toBe("l");
    expect(at(280, 20, true)).toBeNull();
  });
  it("skips hidden layers", () => {
    const hidden = applySceneOps(scene, [{ op: "update", id: "r", patch: { hidden: true } }]);
    expect(hitTest(hidden, { x: 140, y: 140 })).toBe("g");
  });
  it("a new layer starts in the deepest frame under the pointer", () => {
    expect(frameAt(scene, { x: 140, y: 140 })).toBe("g");
    expect(frameAt(scene, { x: 290, y: 290 })).toBe("f");
    expect(frameAt(scene, { x: 10, y: 10 })).toBeNull();
  });
});

describe("drawing", () => {
  it("rectBetween works whichever way the drag went", () => {
    expect(rectBetween({ x: 50, y: 40 }, { x: 10, y: 90 })).toEqual({ x: 10, y: 40, w: 40, h: 50 });
  });

  it("every tool's op is a valid create, by drag or by click, inside a frame or on the canvas", () => {
    const tools: Exclude<Tool, "move">[] = ["frame", "rect", "ellipse", "arrow", "text", "note"];
    for (const tool of tools)
      for (const [a, b] of [
        [
          { x: 150, y: 150 },
          { x: 250, y: 210 },
        ],
        [
          { x: 250, y: 210 },
          { x: 150, y: 150 },
        ],
        [
          { x: 150, y: 150 },
          { x: 150, y: 150 },
        ],
      ] as const) {
        const op = createFor(tool, a, b, "g", { x: 120, y: 120 });
        expect(() => applySceneOps(scene, [op]), `${tool} ${a.x},${a.y}`).not.toThrow();
        expect(op.op === "create" && op.layer.kind).toBe(tool);
      }
  });

  it("a drag sets the box relative to the parent; a click draws the tool's default size", () => {
    const drag = createFor("rect", { x: 150, y: 150 }, { x: 250, y: 210 }, "g", { x: 120, y: 120 }, "a") as Extract<SceneOp, { op: "create" }>;
    expect(drag.layer.box).toEqual({ x: 30, y: 30, w: 100, h: 60 });
    const click = createFor("ellipse", { x: 10, y: 10 }, { x: 10, y: 10 }, null, { x: 0, y: 0 }, "b") as Extract<SceneOp, { op: "create" }>;
    expect(click.layer.box).toEqual({ x: 10, y: 10, w: 100, h: 100 });
  });

  it("an arrow dragged up and to the right runs bottom-left to top-right", () => {
    const op = createFor("arrow", { x: 0, y: 50 }, { x: 80, y: 0 }, null, { x: 0, y: 0 }, "l") as Extract<SceneOp, { op: "create" }>;
    expect(op.layer).toMatchObject({
      kind: "arrow",
      points: [
        [0, 50],
        [80, 0],
      ],
      box: { w: 80, h: 50 },
    });
  });
});

describe("dragging layers into and out of frames (WF-2)", () => {
  // A rect on the canvas at 400,300 beside frame f (100..300).
  const s2 = applySceneOps(scene, [{ op: "create", layer: { id: "q", kind: "rect", parent: null, box: box(400, 300, 20, 20) } }]);
  it("drops into the deepest frame under the pointer, never into itself or its own children", () => {
    expect(dropTarget(s2, ["q"], { x: 140, y: 140 })).toBe("g");
    expect(dropTarget(s2, ["g"], { x: 140, y: 140 })).toBe("f");
    expect(dropTarget(s2, ["f"], { x: 140, y: 140 })).toBeNull();
    expect(dropTarget(s2, ["q"], { x: 10, y: 10 })).toBeNull();
    expect(dropTarget(s2, ["n"], { x: 140, y: 140 })).toBeNull(); // a note stays on the canvas
  });
  it("reparents through the atomic move and keeps the layer's place on the canvas", () => {
    const ops = moveOps(s2, ["q"], { x: -250, y: -170 }, "g"); // to 150,130 on the canvas, inside g (120,120)
    expect(ops).toEqual([
      { op: "move", id: "q", parent: "g" },
      { op: "update", id: "q", patch: { box: box(30, 10, 20, 20) } },
    ]);
    const after = applySceneOps(s2, ops);
    expect(after.layers.q!.parent).toBe("g");
    expect(absOrigin(after, "q")).toEqual({ x: 150, y: 130 });
  });
  it("dragging out of a frame onto the canvas brings it to the top level", () => {
    const after = applySceneOps(s2, moveOps(s2, ["r"], { x: 400, y: 0 }, null));
    expect(after.layers.r!.parent ?? null).toBeNull();
    expect(absOrigin(after, "r")).toEqual({ x: 530, y: 130 });
  });
  it("a move inside the same parent only moves, and a child rides with its dragged parent", () => {
    expect(moveOps(s2, ["r", "g"], { x: 5, y: 0 }, "f")).toEqual([{ op: "update", id: "g", patch: { box: box(25, 20, 100, 100) } }]);
  });
});

describe("resizing drawn layers (WF-2)", () => {
  const b = box(100, 100, 200, 100);
  it("a corner moves its two edges; the opposite corner stays", () => {
    expect(resizeBox(b, "se", { x: 20, y: 10 })).toEqual(box(100, 100, 220, 110));
    expect(resizeBox(b, "nw", { x: 20, y: 10 })).toEqual(box(120, 110, 180, 90));
  });
  it("a side moves one edge only", () => {
    expect(resizeBox(b, "e", { x: 30, y: 50 })).toEqual(box(100, 100, 230, 100));
    expect(resizeBox(b, "n", { x: 30, y: -50 })).toEqual(box(100, 50, 200, 150));
  });
  it("⇧ keeps the aspect, following the larger change", () => {
    const r = resizeBox(b, "se", { x: 100, y: 10 }, { aspect: true });
    expect(r).toEqual(box(100, 100, 300, 150));
    expect(r.w / r.h).toBe(b.w / b.h);
    // A side handle with ⇧ grows the other axis about its centre.
    expect(resizeBox(b, "e", { x: 200, y: 0 }, { aspect: true })).toEqual(box(100, 50, 400, 200));
  });
  it("⌥ resizes from the centre", () => {
    expect(resizeBox(b, "e", { x: 10, y: 0 }, { centre: true })).toEqual(box(90, 100, 220, 100));
    expect(resizeBox(b, "se", { x: 10, y: 10 }, { centre: true })).toEqual(box(90, 90, 220, 120));
  });
  it("a drag past the opposite edge goes on on the other side, and never goes below 1 px", () => {
    expect(resizeBox(b, "e", { x: -500, y: 0 })).toEqual(box(-200, 100, 300, 100));
    expect(flipsOf(b, "e", { x: -500, y: 0 })).toEqual({ x: true, y: false });
    expect(resizeBox(b, "nw", { x: 250, y: 0 })).toEqual(box(300, 100, 50, 100));
    expect(resizeBox(b, "e", { x: -200, y: 0 })).toMatchObject({ w: 1 });
  });
  it("a turned box keeps its opposite corner where it was", () => {
    const corner = (r: typeof b) => turn({ x: r.x, y: r.y }, centreOf(r), 90);
    const to = resizeTurned(b, resizeBox(b, "se", { x: 40, y: 20 }), 90);
    expect(Math.hypot(corner(to).x - corner(b).x, corner(to).y - corner(b).y)).toBeLessThan(1);
  });
  it("a line's points scale with its box, and turn over with it", () => {
    const s = applySceneOps(emptyScene(), [
      {
        op: "create",
        layer: {
          id: "l",
          kind: "arrow",
          parent: null,
          box: box(0, 0, 100, 50),
          points: [
            [0, 0],
            [100, 50],
          ],
        },
      },
    ]);
    const patch = (flip?: { x: boolean; y: boolean }) =>
      (resizeOps(s, ["l"], box(0, 0, 100, 50), box(0, 0, 200, 50), flip)[0] as unknown as { patch: { points: unknown } }).patch.points;
    expect(patch()).toEqual([
      [0, 0],
      [200, 50],
    ]);
    expect(patch({ x: true, y: false })).toEqual([
      [200, 0],
      [0, 50],
    ]);
  });
  it("scales each picked layer with the union box, in its parent's coordinates", () => {
    // r is at 130,130 (30×30) inside g: doubling a box anchored at 130,130 doubles r in place.
    const ops = resizeOps(scene, ["r"], box(130, 130, 30, 30), box(130, 130, 60, 60));
    expect(ops).toEqual([{ op: "update", id: "r", patch: { box: box(10, 10, 60, 60) } }]);
  });
  it("an arrow-key nudge keeps each layer in its parent", () => {
    expect(moveOps(scene, ["r", "n"], { x: 1, y: 0 }, undefined)).toEqual([
      { op: "update", id: "r", patch: { box: box(11, 10, 30, 30) } },
      { op: "update", id: "n", patch: { box: { ...box(401, 0, 50, 50) } } },
    ]);
  });
});

describe("rotating drawn layers (WF-2)", () => {
  it("⇧ snaps the angle to 15° steps, and it stays in -180..180", () => {
    expect(rotateBy(0, 22, true)).toBe(15);
    expect(rotateBy(0, 23, true)).toBe(30);
    expect(rotateBy(170, -170, false)).toBe(20);
  });
  it("one layer turns in place; two swing round their union's centre", () => {
    expect(rotateOps(scene, ["r"], { x: 145, y: 145 }, 90)).toEqual([{ op: "update", id: "r", patch: { box: { ...box(10, 10, 30, 30), rotation: 90 } } }]);
    const two = applySceneOps(emptyScene(), [
      { op: "create", layer: { id: "a", kind: "rect", parent: null, box: box(0, 0, 10, 10) } },
      { op: "create", layer: { id: "b", kind: "rect", parent: null, box: box(90, 0, 10, 10) } },
    ]);
    const ops = rotateOps(two, ["a", "b"], { x: 50, y: 5 }, 90);
    expect(ops.map((o) => (o.op === "update" ? o.patch.box : null))).toEqual([
      { ...box(45, -45, 10, 10), rotation: 90 },
      { ...box(45, 45, 10, 10), rotation: 90 },
    ]);
  });
});
