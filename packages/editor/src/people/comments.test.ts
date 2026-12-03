import { beforeEach, describe, expect, it, vi } from "vitest";
import { frameMenuItems } from "../frames/menuItems.js";
import { createViewStore } from "../view.js";
import { commentTargetOf } from "./target.js";

const el = { frameId: "f", src: "src/a.tsx:3:5", nth: 2, name: "Pill", isComponent: true, box: { x: 0, y: 0, width: 1, height: 1 } };

describe("the comments toggle", () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  });

  it("is on by default, toggles, and is kept across a reload", () => {
    const v = createViewStore();
    expect(v.getState().showComments).toBe(true);
    v.getState().toggleComments();
    expect(v.getState().showComments).toBe(false);
    expect(createViewStore().getState().showComments).toBe(false);
    v.getState().toggleComments();
    expect(createViewStore().getState().showComments).toBe(true);
  });

  it("turning it off closes the new-comment box; opening a box turns it back on", () => {
    const v = createViewStore();
    v.getState().openComment({ src: "frame:f", name: "Home" });
    expect(v.getState().commentTarget?.src).toBe("frame:f");
    v.getState().toggleComments();
    expect(v.getState().commentTarget).toBeNull();
    v.getState().openComment({ src: "frame:f", name: "Home" });
    expect(v.getState().showComments).toBe(true);
    expect(v.getState().commentTarget).not.toBeNull();
  });
});

describe("what a comment is anchored to", () => {
  it("an element by source and nth, a drawn layer by id, a frame by id", () => {
    expect(commentTargetOf({ els: [el] })).toEqual({ src: "src/a.tsx:3:5", nth: 2, name: "Pill", isComponent: true, frameId: "f" });
    expect(commentTargetOf({ layers: [{ id: "L1", kind: "rect" }] })).toEqual({ src: "layer:L1", name: "rect" });
    expect(commentTargetOf({ frame: { id: "f", name: "Home" } })).toEqual({ src: "frame:f", name: "Home", frameId: "f" });
    expect(commentTargetOf({})).toBeNull();
  });
});

describe("the frame menu's Comment", () => {
  const ctx = { simple: false, explore: false, live: true };
  it("shows only when the person can comment, and is live", () => {
    expect(frameMenuItems({}, ctx).some((i) => i.id === "comment")).toBe(false);
    const row = frameMenuItems({}, { ...ctx, comment: true }).find((i) => i.id === "comment");
    expect(row?.disabled).toBe(false);
  });
});
