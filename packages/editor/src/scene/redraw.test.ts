import { applySceneOps, DrawingAnswerSchema, emptyScene, type Layer, type Scene } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { drawnContext, drawnIds, saysDrawing } from "./message.js";
import { redrawOps } from "./redraw.js";

const scene: Scene = applySceneOps(
  emptyScene(),
  [
    { id: "screen", kind: "frame", name: "Sign in", used: true, parent: null, box: { x: 0, y: 0, w: 300, h: 400 } },
    { id: "title", kind: "text", text: "Sign in", parent: "screen", box: { x: 20, y: 20, w: 60, h: 20 } },
    { id: "field", kind: "rect", parent: "screen", box: { x: 20, y: 80, w: 200, h: 40 }, style: { stroke: { value: "red" } } },
  ].map((l) => ({ op: "create", layer: l as Layer })),
);
const made = (answer: object, pages: Parameters<typeof redrawOps>[3] = []) => {
  const { ops, ids } = redrawOps(scene, ["screen"], DrawingAnswerSchema.parse(answer), pages);
  const next = applySceneOps(scene, ops);
  const inside = (next.children[ids[0]!] ?? []).map((id) => next.layers[id]!);
  return { next, ids, root: next.layers[ids[0]!]!, inside };
};

describe("a drawing the agent changed", () => {
  it("is a new one beside the original, which stays as it was", () => {
    const { next, ids, root, inside } = made({
      change: [{ id: "title", text: "Welcome", color: "blue", fontSize: 24 }],
      remove: ["field"],
      add: [
        { id: "card", kind: "frame", in: "screen", x: 20, y: 80, w: 200, h: 100 },
        { kind: "rect", in: "card", x: 10, y: 10, w: 50, h: 20, fill: "green" },
      ],
    });
    for (const id of ["screen", "title", "field"]) expect(next.layers[id]).toEqual(scene.layers[id]);
    expect(ids).toHaveLength(1);
    expect(root).toMatchObject({ name: "Sign in", box: { x: 380, y: 0, w: 300, h: 400 } });
    expect(root).not.toHaveProperty("used");
    expect(inside).toMatchObject([
      { kind: "text", text: "Welcome", color: { value: "blue" }, typeStyle: { value: "24px" } },
      { kind: "frame", box: { x: 20, y: 80, w: 200, h: 100 } },
    ]);
    expect(next.children[inside[1]!.id]!.map((id) => next.layers[id])).toMatchObject([{ kind: "rect", style: { fill: { value: "green" } } }]);
  });

  it("goes past a page that is in the way", () => {
    expect(made({ change: [{ id: "title", text: "Hi" }] }, [{ x: 350, y: 0, w: 1000, h: 800 }]).root.box.x).toBe(1430);
  });

  it("leaves out what names a layer that isn't there", () => {
    const { inside } = made({ change: [{ id: "gone", text: "x" }], remove: ["gone"], add: [{ kind: "arrow", in: "screen" }] });
    expect(inside).toHaveLength(2);
  });

  it("the message says each layer's id, and which drawings it had", () => {
    const said = `Make it blue${drawnContext(scene, ["screen"])}`;
    expect(said).toContain("[title]");
    expect(drawnIds(said)).toEqual(["screen"]);
  });

  it("tells words about the drawing from words about the page", () => {
    expect(saysDrawing("make this sketch wider")).toBe(true);
    expect(saysDrawing("make the header look like my sketch")).toBe(false);
    expect(saysDrawing("make this bigger")).toBe(false);
  });
});
