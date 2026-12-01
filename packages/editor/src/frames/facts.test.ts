import { describe, expect, it } from "vitest";
import { createFramesStore, DEFAULT_VIEWPORTS, selectFrame, type FrameFacts } from "./facts.js";

const FACTS: FrameFacts = { states: [], current: null, viewport: 1280, theme: "system", status: { kind: "live" }, kind: "route" };

describe("frame facts store (#486)", () => {
  it("mirrors what the host says and selects one frame", () => {
    const store = createFramesStore();
    expect(store.getState().viewports).toEqual(DEFAULT_VIEWPORTS);
    store.getState().mirror({ frames: { s1: FACTS, d1: { ...FACTS, kind: "draft", file: "inspa/drafts/a.tsx" } } });
    expect(selectFrame(store.getState(), "s1")).toEqual(FACTS);
    expect(selectFrame(store.getState(), "d1")?.file).toBe("inspa/drafts/a.tsx");
    expect(selectFrame(store.getState(), "nope")).toBeNull();
  });

  it("the same values change nothing, and an unchanged frame keeps its object", () => {
    const store = createFramesStore({ frames: { s1: FACTS, s2: { ...FACTS, viewport: 768 } } });
    const before = store.getState();
    let calls = 0;
    store.subscribe(() => calls++);
    store.getState().mirror({ frames: { s1: { ...FACTS }, s2: { ...FACTS, viewport: 768 } }, viewports: { ...DEFAULT_VIEWPORTS } });
    expect(calls).toBe(0);
    expect(store.getState()).toBe(before);

    store.getState().mirror({ frames: { s1: { ...FACTS }, s2: { ...FACTS, viewport: 1024 } } });
    expect(calls).toBe(1);
    expect(store.getState().frames.s1).toBe(before.frames.s1);
    expect(store.getState().frames.s2!.viewport).toBe(1024);
  });
});

describe("frame updates note (FR-8, #560)", () => {
  it("starts empty, mirrors the host's sentence, keeps it when other fields change, and clears with null", () => {
    const store = createFramesStore();
    expect(store.getState().updates).toBeNull();
    store.getState().mirror({ updates: "Your edits show after the preview is deployed again." });
    expect(store.getState().updates).toBe("Your edits show after the preview is deployed again.");
    store.getState().mirror({ frames: { s1: FACTS }, build: { ok: true } });
    expect(store.getState().updates).toBe("Your edits show after the preview is deployed again.");
    store.getState().mirror({ updates: null });
    expect(store.getState().updates).toBeNull();
  });
});
