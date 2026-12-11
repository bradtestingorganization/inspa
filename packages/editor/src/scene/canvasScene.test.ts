// #1150: the canvas scene loads from and saves to the host's canvas document; a drawing left in localStorage before
// that is read once, saved to the document, then removed; a burst of changes is one debounced save.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCENE_VERSION } from "@inspa/protocol";
import { bindSceneStorage, createCanvasScene } from "./canvasScene.js";
import { applyOp, saveScene } from "./yscene.js";

const KEY = "inspa:canvas-scene";
const old = {
  version: SCENE_VERSION,
  layers: [{ id: "f1", kind: "frame", name: "Frame 1", parent: null, box: { x: 0, y: 0, w: 320, h: 200 } }],
};

let items: Map<string, string>;
beforeEach(() => {
  items = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  });
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("bindSceneStorage", () => {
  it("moves a localStorage drawing into the document once, then removes the localStorage key", async () => {
    items.set(KEY, JSON.stringify(old));
    const saves: unknown[] = [];
    const scene = createCanvasScene();
    bindSceneStorage(scene, { load: async () => null, save: async (s) => void saves.push(s) });
    await vi.runAllTimersAsync();
    expect(saveScene(scene.doc)).toEqual(old);
    expect(saves).toEqual([old]);
    expect(items.has(KEY)).toBe(false);
  });

  it("prefers the document's scene and leaves localStorage alone", async () => {
    items.set(KEY, JSON.stringify({ version: SCENE_VERSION, layers: [] }));
    const scene = createCanvasScene();
    bindSceneStorage(scene, { load: async () => old, save: async () => undefined });
    await vi.runAllTimersAsync();
    expect(saveScene(scene.doc)).toEqual(old);
    expect(items.has(KEY)).toBe(true);
  });

  it("saves a burst of changes once, a moment after the last", async () => {
    const saves: unknown[] = [];
    const scene = createCanvasScene();
    bindSceneStorage(scene, { load: async () => old, save: async (s) => void saves.push(s) });
    await vi.runAllTimersAsync();
    saves.length = 0; // the load's own save
    for (let i = 0; i < 50; i++) applyOp(scene.doc, { op: "update", id: "f1", patch: { box: { x: i, y: 0, w: 320, h: 200 } } });
    expect(saves).toHaveLength(0); // nothing per move
    await vi.runAllTimersAsync();
    expect(saves).toHaveLength(1);
    expect((saves[0] as typeof old).layers[0]!.box.x).toBe(49);
  });
});
