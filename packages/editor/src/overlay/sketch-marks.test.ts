// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import type { MarkBox } from "@inspa/protocol";
import { createViewStore } from "../view.js";
import { buildTree } from "./hit.js";
import { attach, classify, createSketchStore, faded, makeMark, makeWord, sketchOf, takeSketchMarks, useSketchMarks, type SketchPoint } from "./sketch-marks.js";
import { createOverlayStore, OverlayContext } from "./selection.js";
import { sketchKey } from "./useSketchKeys.js";

const box = (src: string, x: number, y: number, width: number, height: number, depth: number, extra: Partial<MarkBox> = {}): MarkBox =>
  ({ src, tag: "div", x, y, width, height, depth, ...extra }) as MarkBox;

// A page with a header and a row holding two pills (the second written at the same source as the first).
const tree = buildTree([
  box("src/Page.tsx:3:2", 0, 0, 800, 600, 0, { tag: "main" }),
  box("src/Page.tsx:4:4", 0, 0, 800, 80, 1, { tag: "header" }),
  box("src/Row.tsx:9:4", 0, 100, 800, 40, 1),
  box("src/Pill.tsx:2:2", 600, 108, 60, 24, 2, { tag: "span", component: "StatusPill", usage: "src/Row.tsx:12:6" }),
  box("src/Pill.tsx:2:2", 700, 108, 60, 24, 2, { tag: "span", component: "StatusPill", usage: "src/Row.tsx:12:6" }),
]);

function line(a: SketchPoint, b: SketchPoint, n = 12): SketchPoint[] {
  return Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n }));
}
function loop(c: SketchPoint, r: number, n = 24): SketchPoint[] {
  return Array.from({ length: n + 1 }, (_, i) => ({ x: c.x + r * Math.cos((2 * Math.PI * i) / n), y: c.y + r * Math.sin((2 * Math.PI * i) / n) }));
}
const zigzag: SketchPoint[] = [0, 1, 2, 3, 4, 5, 6].map((i) => ({ x: 100 + i * 12, y: i % 2 ? 300 : 340 }));

describe("sketch strokes (OV-12)", () => {
  it("tells a ring, an arrow and a scribble apart, and ignores a click", () => {
    expect(classify(loop({ x: 200, y: 200 }, 40))).toBe("ring");
    expect(classify(line({ x: 10, y: 10 }, { x: 200, y: 60 }))).toBe("arrow");
    expect(classify(zigzag)).toBe("scribble");
    expect(classify([{ x: 5, y: 5 }])).toBeNull();
    expect(classify(line({ x: 5, y: 5 }, { x: 7, y: 6 }))).toBeNull();
  });

  it("attaches a mark to the element under it: a ring's middle, an arrow's head", () => {
    const ring = makeMark("a", "s1", loop({ x: 730, y: 120 }, 30), tree)!;
    expect(ring.kind).toBe("ring");
    // The second StatusPill, the second element written at its source.
    expect(ring.target).toEqual({ src: "src/Pill.tsx:2:2", nth: 1, name: "StatusPill" });
    expect(ring.points).toHaveLength(2);
    const arrow = makeMark("b", "s1", line({ x: 300, y: 400 }, { x: 400, y: 40 }), tree)!;
    expect(arrow.kind).toBe("arrow");
    expect(arrow.target?.name).toBe("header");
    expect(arrow.points).toEqual([
      { x: 300, y: 400 },
      { x: 400, y: 40 },
    ]);
    expect(attach(tree, { x: 2000, y: 2000 })).toBeNull();
    expect(attach(undefined, { x: 1, y: 1 })).toBeNull();
  });

  it("writes a word where Sketch was clicked, attached to the element there; no words, no mark", () => {
    const w = makeWord("w", "s1", { x: 40, y: 20 }, "  louder ", tree)!;
    expect(w).toMatchObject({ kind: "word", text: "louder", points: [{ x: 40, y: 20 }], target: { name: "header" } });
    expect(makeWord("w", "s1", { x: 40, y: 20 }, "   ", tree)).toBeNull();
  });

  it("fades outside Sketch", () => {
    expect(faded(true)).toBe(false);
    expect(faded(false)).toBe(true);
  });
});

describe("the sketch store", () => {
  it("keeps marks until a run takes them, then clears them and keeps them in history", () => {
    const s = createSketchStore(() => 42);
    s.getState().add(makeMark("a", "s1", zigzag, tree)!);
    s.getState().add(makeMark("b", "s1", loop({ x: 200, y: 200 }, 40), tree)!);
    expect(s.getState().marks).toHaveLength(2);
    const taken = s.getState().take();
    expect(taken.map((m) => m.id)).toEqual(["a", "b"]);
    expect(s.getState().marks).toEqual([]);
    expect(s.getState().history).toEqual([{ at: 42, marks: taken }]);
    expect(s.getState().take()).toEqual([]);
    expect(s.getState().history).toHaveLength(1);
  });

  it("takes only the marks on the given frames; the rest stay on the canvas", () => {
    const s = createSketchStore(() => 7);
    s.getState().add(makeMark("a", "s1", zigzag, tree)!);
    s.getState().add(makeMark("b", "s2", zigzag, tree)!);
    expect(
      s
        .getState()
        .take(["s2"])
        .map((m) => m.id),
    ).toEqual(["b"]);
    expect(s.getState().marks.map((m) => m.id)).toEqual(["a"]);
    expect(s.getState().history.map((h) => h.marks.map((m) => m.id))).toEqual([["b"]]);
    expect(s.getState().take(["s3"])).toEqual([]);
  });

  it("is one per editor, readable by the composer's hook and cleared by takeSketchMarks", () => {
    const overlay = createOverlayStore(createViewStore());
    expect(sketchOf(overlay)).toBe(sketchOf(overlay));
    const wrapper = ({ children }: { children: ReactNode }) => createElement(OverlayContext.Provider, { value: overlay }, children);
    const { result } = renderHook(() => useSketchMarks(), { wrapper });
    expect(result.current).toHaveLength(0);
    act(() => {
      sketchOf(overlay)
        .getState()
        .add(makeMark("a", "s1", zigzag, tree)!);
      sketchOf(overlay)
        .getState()
        .add(makeMark("b", "s1", zigzag, tree)!);
    });
    expect(result.current).toHaveLength(2);
    let taken: unknown[] = [];
    act(() => {
      taken = takeSketchMarks(overlay);
    });
    expect(taken).toHaveLength(2);
    expect(result.current).toHaveLength(0);
    // Outside an editor, no marks.
    expect(renderHook(() => useSketchMarks()).result.current).toEqual([]);
  });
});

describe("the Sketch keys (P, Esc done)", () => {
  const key = (k: string, extra: Partial<KeyboardEvent> = {}) =>
    ({
      key: k,
      code: k.length === 1 ? `Key${k.toUpperCase()}` : k,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      defaultPrevented: false,
      isComposing: false,
      ...extra,
    }) as KeyboardEvent;
  it("P turns Sketch on, Esc turns it off", () => {
    expect(sketchKey(key("p"), false, false)).toBe("on");
    expect(sketchKey(key("Escape"), true, false)).toBe("off");
    expect(sketchKey(key("Escape"), false, false)).toBeNull();
    expect(sketchKey(key("p"), true, false)).toBeNull();
  });
  it("leaves ⌘P, a repeat, Interact and a handled key alone", () => {
    expect(sketchKey(key("p", { metaKey: true }), false, false)).toBeNull();
    expect(sketchKey(key("p", { shiftKey: true }), false, false)).toBeNull();
    expect(sketchKey(key("p", { repeat: true }), false, false)).toBeNull();
    expect(sketchKey(key("p"), false, true)).toBeNull();
    expect(sketchKey(key("p", { defaultPrevented: true }), false, false)).toBeNull();
  });
});
