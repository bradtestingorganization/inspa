import { describe, expect, it } from "vitest";
import { createViewStore } from "./view.js";
import { drawnContext } from "./scene/draw.js";
import { drawOps } from "./scene/CanvasDraw.js";
import { emptyScene, applySceneOps } from "@inspa/protocol";

describe("draw mode and the picked layers live in the view store (E16)", () => {
  it("setDraw enters and leaves; leaving keeps the picked layers (only the person clears a selection)", () => {
    const v = createViewStore();
    expect(v.getState().draw).toBeNull();
    v.getState().setDraw("rect");
    v.getState().setDrawSelection([{ id: "a", name: "Rectangle", kind: "rect", box: { x: 0, y: 0, w: 10, h: 10 } }]);
    expect(v.getState().draw).toBe("rect");
    v.getState().setDraw(null);
    expect(v.getState().drawSelection).toHaveLength(1);
  });

  it("picked images are cleared by selecting a frame, and picking images clears the frames", () => {
    const v = createViewStore();
    v.getState().select("s1");
    v.getState().setSelectedNotes(["n1"]);
    expect(v.getState().selectedNotes).toEqual(["n1"]);
    expect(v.getState().selected).toBeNull();
    v.getState().select("s2");
    expect(v.getState().selectedNotes).toEqual([]);
    v.getState().setSelectedNotes(["n1"], true);
    expect(v.getState().selected).toBe("s2");
  });
});

describe("drawing on the canvas", () => {
  it("a frame wraps the top-level layers it covers, keeping their place on the canvas", () => {
    let scene = emptyScene();
    scene = applySceneOps(scene, drawOps(scene, "rect", { x: 100, y: 100 }, { x: 160, y: 140 }, "r1"));
    scene = applySceneOps(scene, drawOps(scene, "ellipse", { x: 400, y: 400 }, { x: 440, y: 440 }, "e1"));
    const ops = drawOps(scene, "frame", { x: 50, y: 50 }, { x: 250, y: 200 }, "f1");
    scene = applySceneOps(scene, ops);
    expect(scene.children[""]).toEqual(["e1", "f1"]);
    expect(scene.children["f1"]).toEqual(["r1"]);
    expect(scene.layers["r1"]!.box).toMatchObject({ x: 50, y: 50 });
  });

  it("a shape started inside a drawn frame is its child; on bare canvas it is top level", () => {
    let scene = emptyScene();
    scene = applySceneOps(scene, drawOps(scene, "frame", { x: 0, y: 0 }, { x: 300, y: 300 }, "f1"));
    scene = applySceneOps(scene, drawOps(scene, "rect", { x: 20, y: 20 }, { x: 80, y: 60 }, "in"));
    scene = applySceneOps(scene, drawOps(scene, "rect", { x: 500, y: 500 }, { x: 560, y: 540 }, "out"));
    expect(scene.layers["in"]!.parent).toBe("f1");
    expect(scene.layers["out"]!.parent).toBeNull();
  });

  it("a prompt reads the picked layers", () => {
    expect(drawnContext([{ name: "Note", kind: "note", box: { x: 1, y: 2, w: 200, h: 150 }, text: "Make this" }])).toBe(
      '\n\nDrawn on the canvas, selected:\n- Note (note, 200 × 150 at 1, 2): "Make this"',
    );
  });
});

describe("the Pencil (E16, ⇧P)", () => {
  it("a freehand stroke is one smoothed pencil layer in a box that holds it; one point is nothing", async () => {
    const { pencilOp, smoothPath } = await import("./scene/draw.js");
    expect(pencilOp([{ x: 5, y: 5 }], null, { x: 0, y: 0 })).toBeNull();
    const op = pencilOp(
      [
        { x: 10, y: 20 },
        { x: 20, y: 30 },
        { x: 40, y: 25 },
      ],
      null,
      { x: 0, y: 0 },
      "p1",
    )!;
    expect(op.op).toBe("create");
    const layer = op.op === "create" ? op.layer : null;
    expect(layer).toMatchObject({ kind: "pencil", id: "p1", parent: null });
    expect(layer!.box.x).toBeGreaterThanOrEqual(10);
    expect(layer!.kind === "pencil" && layer!.points[0]).toEqual([0, expect.any(Number)].map((v, i) => (i === 0 ? 0 : v)) as never);
    expect(
      smoothPath([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
      ]),
    ).toHaveLength(6);
  });
});
