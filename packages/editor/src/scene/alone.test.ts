import type { Layer, Scene } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { isDrawnScreen, sceneAlone } from "./alone.js";

const layer = (id: string, x: number, kind: "frame" | "rect" = "rect", parent: string | null = null) =>
  ({ id, kind, parent, box: { x, y: 0, w: 10, h: 10 } }) as unknown as Layer;
const scene: Scene = {
  layers: Object.fromEntries(
    [layer("screen", 200, "frame"), layer("inside", 0, "rect", "screen"), layer("on-page", 50), layer("away", 500)].map((l) => [l.id, l]),
  ),
  children: { "": ["screen", "on-page", "away"], screen: ["inside"] },
};
const page = { x: 0, y: 0, w: 100, h: 100 };
const before = new Set(["screen", "on-page", "away"]);
const shown = (s: Scene) => Object.values(s.layers).flatMap((l) => (l.hidden ? [] : [l.id]));

describe("the drawings focus mode shows", () => {
  it("all of them with nothing open alone", () => {
    expect(sceneAlone(scene, null)).toBe(scene);
  });

  it("none over a page; while drawing, the ones on that page and what is added", () => {
    // "inside" goes with the screen it is on.
    expect(shown(sceneAlone(scene, { id: "p", page, drawing: false, before }))).toEqual(["inside"]);
    expect(shown(sceneAlone(scene, { id: "p", page, drawing: true, before }))).toEqual(["inside", "on-page"]);
    expect(shown(sceneAlone(scene, { id: "p", page, drawing: true, before: new Set(["screen", "on-page"]) }))).toEqual(["inside", "on-page", "away"]);
  });

  it("an open drawn screen with what is on it, and never writes to the scene", () => {
    expect(shown(sceneAlone(scene, { id: "screen", drawing: false, before }))).toEqual(["screen", "inside"]);
    expect(Object.values(scene.layers).some((l) => l.hidden)).toBe(false);
  });

  it("only a frame on the canvas itself is a drawn screen", () => {
    expect(["screen", "inside", "on-page", "none"].map((id) => isDrawnScreen(scene.layers[id]))).toEqual([true, false, false, false]);
  });
});
