// #1150: each draft frame's scene loads from and saves to the host's canvas document (`frames.<id>`); a drawing left in
// localStorage before that is read once, saved to the document, then removed; a burst of changes is one debounced save.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCENE_VERSION } from "@inspa/protocol";
import { DRAFT_ORIGIN, openDraft, setDraftSceneStorage } from "./draftDocs.js";
import { applyOp, saveScene } from "./yscene.js";

const KEY = "inspa:draft-scene:";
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
  setDraftSceneStorage(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("openDraft with the host's storage", () => {
  it("moves a localStorage drawing into the document once, then removes the localStorage key", async () => {
    items.set(`${KEY}d-migrate`, JSON.stringify(old));
    const save = vi.fn(async (_id: string, _scene: unknown) => undefined);
    setDraftSceneStorage({ load: async () => null, save });
    const { doc } = openDraft("d-migrate");
    await vi.runAllTimersAsync();
    expect(saveScene(doc)).toEqual(old);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("d-migrate", old);
    expect(items.has(`${KEY}d-migrate`)).toBe(false);
  });

  it("opens the document's scene and leaves a stale localStorage copy unread", async () => {
    items.set(`${KEY}d-doc`, JSON.stringify({ version: SCENE_VERSION, layers: [] }));
    const save = vi.fn(async (_id: string, _scene: unknown) => undefined);
    setDraftSceneStorage({ load: async (id) => (id === "d-doc" ? old : null), save });
    const { doc } = openDraft("d-doc");
    await vi.runAllTimersAsync();
    expect(saveScene(doc)).toEqual(old);
    for (const [, scene] of save.mock.calls) expect(scene).toEqual(old); // never the stale localStorage copy
  });

  it("saves a burst of changes once, a moment after the last", async () => {
    const save = vi.fn(async () => undefined);
    setDraftSceneStorage({ load: async () => null, save });
    const { doc } = openDraft("d-burst");
    await vi.runAllTimersAsync();
    for (let i = 0; i < 20; i++)
      applyOp(
        doc,
        { op: "create", layer: { id: `r${i}`, kind: "rect", name: `Rect ${i}`, parent: null, box: { x: i, y: 0, w: 10, h: 10 } } } as never,
        DRAFT_ORIGIN,
      );
    expect(save).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(save).toHaveBeenCalledTimes(1);
    expect(items.size).toBe(0);
  });
});
