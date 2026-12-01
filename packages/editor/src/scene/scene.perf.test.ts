// DR-11 groundwork: an op costs the same at 2,000 layers as at 20 (it reads only the layers it names), and a whole scene
// loads in one pass. The bounds are loose on purpose (a shared CI box); the doc's budget is a drawn change in ≤ 16 ms.
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { applySceneOps, emptyScene, sceneFromJson, sceneToJson, type SceneOp } from "@inspa/protocol";
import { applyOp, loadScene, readScene } from "./yscene.js";

const box = { x: 0, y: 0, w: 10, h: 10 };
const N = 2000;
const create = (i: number): SceneOp => ({ op: "create", layer: { id: `r${i}`, kind: "rect", parent: "f", box } });
const frame: SceneOp = { op: "create", layer: { id: "f", kind: "frame", parent: null, box } };
const time = (f: () => void) => {
  const t = performance.now();
  f();
  return performance.now() - t;
};

describe("scene at 2,000 layers", () => {
  it("applyOp stays flat: 2,000 creates, then updates and a delete, each far inside a frame", () => {
    const doc = new Y.Doc();
    applyOp(doc, frame);
    const build = time(() => {
      for (let i = 0; i < N; i++) applyOp(doc, create(i));
    });
    const update = time(() => {
      for (let i = 0; i < 200; i++) applyOp(doc, { op: "update", id: `r${i}`, patch: { box: { ...box, x: i } } });
    });
    const del = time(() => applyOp(doc, { op: "delete", id: "r1999" }));
    expect(build / N).toBeLessThan(2); // ms per create, measured ~0.015
    expect(update / 200).toBeLessThan(2); // ms per update, measured ~0.04
    expect(del).toBeLessThan(16);
    expect(Object.keys(readScene(doc).layers).length).toBe(N);
  });

  it("a scene loads and a patch applies in one pass over the layers", () => {
    const scene = applySceneOps(emptyScene(), [frame, ...Array.from({ length: N }, (_, i) => create(i))]);
    expect(time(() => sceneFromJson(sceneToJson(scene)))).toBeLessThan(1000);
    const doc = new Y.Doc();
    expect(time(() => loadScene(doc, sceneToJson(scene)))).toBeLessThan(2000);
    const patch: SceneOp[] = Array.from({ length: 100 }, (_, i) => ({ op: "update", id: `r${i}`, patch: { box: { ...box, y: i } } }));
    expect(time(() => applySceneOps(scene, patch))).toBeLessThan(16);
  });
});
