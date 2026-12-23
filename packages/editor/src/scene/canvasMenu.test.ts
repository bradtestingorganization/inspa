import { describe, expect, it } from "vitest";
import type { Scene } from "@inspa/protocol";
import {
  addDraftBeside,
  canAddDraft,
  DRAFT_GAP,
  DRAFT_SIZE,
  draftBeside,
  draftOps,
  draftSize,
  pasteOps,
  PASTE_MAX,
  registerDraftAdder,
  topLevelBoxes,
  withDrawings,
} from "./canvasMenu.js";
import { boundCamera, fitBox } from "../camera.js";
import { frameBounds } from "../doc.js";

const empty: Scene = { layers: {}, children: { "": [] } } as unknown as Scene;

describe("canvas menu drawing verbs (SH-1)", () => {
  it("Add a draft makes one top-level drawn frame named Draft at the point", () => {
    const ops = draftOps({ x: 100.4, y: 50.6 }, "d1");
    expect(ops).toHaveLength(1);
    const op = ops[0]!;
    expect(op.op).toBe("create");
    if (op.op !== "create") return;
    expect(op.layer).toMatchObject({ id: "d1", kind: "frame", name: "Draft", parent: null, box: { x: 100, y: 51, w: 390, h: 300 } });
  });

  it("the camera counts a drawing far from the pages as on the canvas", () => {
    const far = draftOps({ x: 0, y: 9000 }, "far")[0]!;
    if (far.op !== "create") throw new Error("not a create");
    const page = { x: 0, y: 0, w: 1280, h: 800 };
    const all = frameBounds(withDrawings([page], { ...empty, layers: { far: far.layer } } as Scene))!;
    const over = fitBox({ x: 0, y: 9000, w: 390, h: 300 }, 1440, 900);
    expect(boundCamera(over, all, 1440, 900)).toBe(over);
    expect(boundCamera(over, frameBounds([page]), 1440, 900)).not.toBe(over);
  });

  it("Paste makes one text layer with the clipboard's text, sized to it", () => {
    const ops = pasteOps(empty, "  Hello\r\nworld, a longer line  ", { x: 10, y: 20 }, "t1");
    expect(ops).toHaveLength(1);
    const op = ops[0]!;
    if (op.op !== "create" || op.layer.kind !== "text") throw new Error("not a text create");
    expect(op.layer.text).toBe("Hello\nworld, a longer line");
    expect(op.layer.parent).toBeNull();
    expect(op.layer.box.x).toBe(10);
    expect(op.layer.box.h).toBeGreaterThanOrEqual(48);
  });

  it("Paste of nothing makes nothing, and long text is cut", () => {
    expect(pasteOps(empty, "   \n ", { x: 0, y: 0 })).toEqual([]);
    const op = pasteOps(empty, "x".repeat(PASTE_MAX + 50), { x: 0, y: 0 })[0]!;
    if (op.op !== "create" || op.layer.kind !== "text") throw new Error("not a text create");
    expect(op.layer.text).toHaveLength(PASTE_MAX);
  });

  it("a draft takes a screen's size chip when given one", () => {
    const op = draftOps({ x: 0, y: 0 }, "d2", { w: 390.4, h: 844 })[0]!;
    if (op.op !== "create") throw new Error("not a create");
    expect(op.layer).toMatchObject({ kind: "frame", name: "Draft", parent: null, box: { x: 0, y: 0, w: 390, h: 844 } });
  });
});

describe("a blank draft in an open project (#1932)", () => {
  const frames = [
    { id: "s1", x: 0, y: 40, w: 1280, h: 800 },
    { id: "s2", x: 1360, y: 0, w: 390, h: 844 },
  ];

  it("takes the focused screen's size chip, else the selected one's, else desktop", () => {
    expect(draftSize(frames, ["s2", "s1"])).toEqual({ w: 390, h: 844 });
    expect(draftSize(frames, [null, "s1"])).toEqual({ w: 1280, h: 800 });
    expect(draftSize(frames, ["gone", undefined])).toEqual(DRAFT_SIZE);
    expect(draftSize([], [])).toEqual({ w: 1280, h: 800 });
  });

  it("goes right of every frame and top-level drawing, level with the topmost frame", () => {
    expect(draftBeside(frames, [])).toEqual({ x: 1750 + DRAFT_GAP, y: 0 });
    expect(draftBeside(frames, [{ x: 1800, y: 900, w: 400, h: 300 }])).toEqual({ x: 2200 + DRAFT_GAP, y: 0 });
    expect(draftBeside([], [{ x: 10, y: 20, w: 30, h: 40 }])).toEqual({ x: 40 + DRAFT_GAP, y: 20 });
    expect(draftBeside([], [])).toEqual({ x: 0, y: 0 });
  });

  it("counts only top-level drawn layers", () => {
    const scene = {
      layers: {
        f: { id: "f", kind: "frame", parent: null, box: { x: 0, y: 0, w: 100, h: 100 } },
        r: { id: "r", kind: "rect", parent: "f", box: { x: 500, y: 0, w: 10, h: 10 } },
      },
      children: { "": ["f"], f: ["r"] },
    } as unknown as Scene;
    expect(topLevelBoxes(scene)).toEqual([{ x: 0, y: 0, w: 100, h: 100 }]);
  });

  it("Home reaches the canvas only while one is registered", () => {
    expect(canAddDraft()).toBe(false);
    expect(addDraftBeside()).toBeNull();
    let calls = 0;
    const off = registerDraftAdder(() => {
      calls++;
      return null;
    });
    expect(canAddDraft()).toBe(true);
    addDraftBeside();
    expect(calls).toBe(1);
    off();
    expect(canAddDraft()).toBe(false);
  });
});
