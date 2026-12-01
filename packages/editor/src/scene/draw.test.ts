import { describe, expect, it } from "vitest";
import { applySceneOps, emptyScene, type SceneOp } from "@inspa/protocol";
import { absOrigin, createFor, frameAt, hitTest, rectBetween, type Tool } from "./draw.js";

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
    const tools: Exclude<Tool, "move">[] = ["frame", "rect", "ellipse", "line", "arrow", "text", "note"];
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

  it("a line dragged up and to the right runs bottom-left to top-right", () => {
    const op = createFor("line", { x: 0, y: 50 }, { x: 80, y: 0 }, null, { x: 0, y: 0 }, "l") as Extract<SceneOp, { op: "create" }>;
    expect(op.layer).toMatchObject({
      kind: "line",
      points: [
        [0, 50],
        [80, 0],
      ],
      box: { w: 80, h: 50 },
    });
  });
});
