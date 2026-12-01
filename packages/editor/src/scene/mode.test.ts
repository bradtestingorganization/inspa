import { describe, expect, it } from "vitest";
import { applySceneOps, emptyScene, type SceneOp } from "@inspa/protocol";
import { createViewStore } from "../view.js";
import { TOOLS, TOOL_KEYS, layersIn, pickInScope } from "./draw.js";
import { INITIAL_MODE, endGesture, enterComment, enterDraw, escStep, leaveDraw, modeOf, pressTarget, selectionOf, toggleLock } from "./mode.js";
import { drawOps } from "./CanvasDraw.js";
import { STROKE_ONLY } from "./SceneView.js";

const frameAt = (id: string, x: number, y: number, w: number, h: number): SceneOp => ({
  op: "create",
  layer: { id, kind: "frame", parent: null, box: { x, y, w, h } },
});

describe("the mode machine (E16)", () => {
  it("has the four modes and a transition table: tools enter draw, comment replaces draw, leaving goes back to select", () => {
    expect(modeOf(INITIAL_MODE)).toBe("select");
    expect(modeOf(INITIAL_MODE, true)).toBe("interact");
    expect(modeOf(enterDraw(INITIAL_MODE, "rect"))).toBe("draw");
    expect(modeOf(enterComment(enterDraw(INITIAL_MODE, "rect")))).toBe("comment");
    expect(modeOf(enterDraw(enterComment(INITIAL_MODE), "frame"))).toBe("draw");
    expect(modeOf(leaveDraw(enterDraw(INITIAL_MODE, "rect")))).toBe("select");
  });

  it("a one-shot tool ends with its gesture; Pencil is sticky; a locked tool stays; ⇧ keeps the tool", () => {
    expect(endGesture(enterDraw(INITIAL_MODE, "rect")).draw).toBeNull();
    expect(endGesture(enterDraw(INITIAL_MODE, "pencil")).draw).toBe("pencil");
    expect(endGesture(enterDraw(INITIAL_MODE, "rect", true)).draw).toBe("rect");
    expect(endGesture(enterDraw(INITIAL_MODE, "rect"), true).draw).toBe("rect");
    // Q toggles the lock
    const locked = toggleLock(enterDraw(INITIAL_MODE, "ellipse"));
    expect(locked.drawLocked).toBe(true);
    expect(endGesture(locked).draw).toBe("ellipse");
    expect(toggleLock(locked).drawLocked).toBe(false);
  });

  it("the Esc ladder: menu, text edit, gesture, lock, one-shot tool, scope, selection, then the mode", () => {
    const tool = enterDraw(INITIAL_MODE, "rect");
    expect(escStep(tool, { menuOpen: true, textEditing: true, gesture: true })).toBe("menu");
    expect(escStep(tool, { textEditing: true, gesture: true })).toBe("text-edit");
    expect(escStep(tool, { gesture: true })).toBe("gesture");
    expect(escStep(enterDraw(INITIAL_MODE, "pencil"), {})).toBe("drop-lock");
    expect(escStep(tool, { scope: "f", selection: 2 })).toBe("end-tool");
    expect(escStep(INITIAL_MODE, { scope: "f", selection: 2 })).toBe("up-scope");
    expect(escStep(INITIAL_MODE, { selection: 2 })).toBe("clear-selection");
    expect(escStep(enterComment(INITIAL_MODE), {})).toBe("leave-mode");
    expect(escStep(INITIAL_MODE, {})).toBe("none");
  });

  it("through the view store: the layer a gesture made stays selected when the one-shot tool ends; only leaving a tool keeps the selection", () => {
    const v = createViewStore();
    v.getState().setDraw("rect");
    v.getState().setDrawSelection([{ id: "a", name: "Rectangle", kind: "rect", box: { x: 0, y: 0, w: 1, h: 1 } }]);
    v.getState().endGesture();
    expect(v.getState().draw).toBeNull();
    expect(v.getState().drawSelection).toHaveLength(1);
    v.getState().setDraw("pencil");
    v.getState().endGesture();
    expect(v.getState().draw).toBe("pencil");
    v.getState().toggleDrawLock();
    expect(v.getState().drawLocked).toBe(false);
    v.getState().leaveDraw();
    expect(v.getState().draw).toBeNull();
    expect(v.getState().drawSelection).toHaveLength(1);
  });

  it("has no Move tool: not in the strip, not on a key, and V is not a tool key", () => {
    expect(TOOLS.map((t) => t.tool)).not.toContain("move");
    expect(Object.values(TOOL_KEYS)).not.toContain("move");
    expect(TOOL_KEYS["v"]).toBeUndefined();
    // Frame, then Note, then the shapes
    expect(TOOLS.slice(0, 2).map((t) => t.tool)).toEqual(["frame", "note"]);
    expect(TOOLS.map((t) => t.tool)).toContain("pencil");
  });

  it("presses go to the chrome, then the tool in hand, then a scene layer, then the app's element, then its frame", () => {
    const all = { chrome: true, tool: true, layer: true, element: true, frame: true };
    expect(pressTarget(all)).toBe("chrome");
    expect(pressTarget({ ...all, chrome: false })).toBe("tool");
    expect(pressTarget({ ...all, chrome: false, tool: false })).toBe("layer");
    expect(pressTarget({ chrome: false, tool: false, layer: false, element: true, frame: true })).toBe("element");
    expect(pressTarget({ chrome: false, tool: false, layer: false, element: false, frame: true })).toBe("frame");
    expect(pressTarget({ chrome: false, tool: false, layer: false, element: false, frame: false })).toBe("canvas");
  });
});

describe("picking layers in a scope", () => {
  it("a click picks the frame until it is entered; entered, it picks the child; ⌘-click the deepest", () => {
    let scene = emptyScene();
    scene = applySceneOps(scene, [
      frameAt("f", 0, 0, 400, 300),
      { op: "create", layer: { id: "r", kind: "rect", parent: "f", box: { x: 10, y: 10, w: 50, h: 50 } } },
    ]);
    expect(pickInScope(scene, "r", null, false)).toBe("f");
    expect(pickInScope(scene, "r", "f", false)).toBe("r");
    expect(pickInScope(scene, "r", null, true)).toBe("r");
    // a layer outside the scope entered is picked at the top
    scene = applySceneOps(scene, [{ op: "create", layer: { id: "s", kind: "rect", parent: null, box: { x: 500, y: 0, w: 10, h: 10 } } }]);
    expect(pickInScope(scene, "s", "f", false)).toBe("s");
  });
});

describe("drawing: notes and frames", () => {
  it("a note is always top level, even drawn or moved into a frame, and stays where it was drawn on the canvas", () => {
    let scene = emptyScene();
    scene = applySceneOps(scene, [frameAt("f", 100, 100, 400, 300)]);
    scene = applySceneOps(scene, drawOps(scene, "note", { x: 150, y: 160 }, { x: 350, y: 300 }, "n1"));
    expect(scene.layers["n1"]!.parent).toBeNull();
    expect(scene.layers["n1"]!.box).toMatchObject({ x: 150, y: 160 });
    // the op layer rewrites a note created under a frame, converting the box to the canvas's
    scene = applySceneOps(scene, [{ op: "create", layer: { id: "n2", kind: "note", parent: "f", text: "", box: { x: 10, y: 20, w: 200, h: 150 } } }]);
    expect(scene.layers["n2"]!.parent).toBeNull();
    expect(scene.layers["n2"]!.box).toMatchObject({ x: 110, y: 120 });
    scene = applySceneOps(scene, [{ op: "move", id: "n1", parent: "f" }]);
    expect(scene.layers["n1"]!.parent).toBeNull();
  });

  it("a frame drawn over notes never takes them in; it wraps the shapes it covers", () => {
    let scene = emptyScene();
    scene = applySceneOps(scene, drawOps(scene, "rect", { x: 20, y: 20 }, { x: 60, y: 50 }, "r"));
    scene = applySceneOps(scene, drawOps(scene, "note", { x: 70, y: 20 }, { x: 150, y: 90 }, "n"));
    scene = applySceneOps(scene, drawOps(scene, "frame", { x: 0, y: 0 }, { x: 400, y: 300 }, "f"));
    expect(scene.layers["n"]!.parent).toBeNull();
    expect(scene.layers["r"]!.parent).toBe("f");
  });
});

describe("freehand has no visible box", () => {
  it("pencil, path, line and arrow are stroke-only: their layer carries no outline or fill", () => {
    for (const k of ["pencil", "path", "line", "arrow"]) expect(STROKE_ONLY.has(k)).toBe(true);
    for (const k of ["rect", "ellipse", "frame", "text", "note"]) expect(STROKE_ONLY.has(k)).toBe(false);
  });
});

describe("one selection at a time, kept in the store's setters", () => {
  const ref = (id: string) => ({ id, name: id, kind: "rect", box: { x: 0, y: 0, w: 1, h: 1 } });
  it("picking a frame, a connector or notes lets go of the layers in the same set; picking layers lets go of the rest", () => {
    const v = createViewStore();
    v.getState().setDrawSelection([ref("a")]);
    expect(selectionOf(v.getState())).toEqual({ kind: "layers", ids: ["a"] });
    v.getState().select("f1");
    expect(selectionOf(v.getState())).toEqual({ kind: "frames", ids: ["f1"] });
    v.getState().setDrawSelection([ref("a")]);
    v.getState().selectConnector("c1");
    expect(selectionOf(v.getState()).kind).toBe("connector");
    v.getState().setDrawSelection([ref("a")]);
    expect(v.getState().selectedConnector).toBeNull();
    v.getState().setSelectedNotes(["n1"]);
    expect(selectionOf(v.getState()).kind).toBe("notes");
  });
  it("a marquee or the Layers panel picks frames and layers together through pickMany; ⇧ keeps what was picked", () => {
    const v = createViewStore();
    v.getState().pickMany(["f1", "f2"], [ref("a")]);
    expect(selectionOf(v.getState())).toEqual({ kind: "mixed", ids: ["f1", "f2", "a"] });
    expect(v.getState().selected).toBe("f1");
    v.getState().pickMany([], []);
    expect(selectionOf(v.getState()).kind).toBe("none");
  });
});

describe("marquee over the scene", () => {
  it("layersIn takes the top-level layers it touches, not hidden or locked ones", () => {
    let scene = emptyScene();
    scene = applySceneOps(scene, [
      { op: "create", layer: { id: "a", kind: "rect", parent: null, box: { x: 0, y: 0, w: 50, h: 50 } } },
      { op: "create", layer: { id: "b", kind: "rect", parent: null, box: { x: 500, y: 0, w: 50, h: 50 } } },
      { op: "create", layer: { id: "c", kind: "rect", parent: null, hidden: true, box: { x: 10, y: 10, w: 20, h: 20 } } },
    ]);
    expect(layersIn(scene, -5, -5, 100, 100)).toEqual(["a"]);
    expect(layersIn(scene, 100, 100, -5, -5)).toEqual(["a"]);
  });
});
