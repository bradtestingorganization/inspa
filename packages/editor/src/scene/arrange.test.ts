import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import type { Layer, SceneOp } from "@inspa/protocol";
import {
  alignOps,
  copyClip,
  distributeOps,
  duplicateOps,
  groupOps,
  pasteOps,
  renameOps,
  toggleFlagOps,
  treeDropOps,
  ungroupOps,
  zOrderOps,
  GROUP_NAME,
} from "./arrange.js";
import { hitTest } from "./draw.js";
import { applyOp, readScene, sceneUndo } from "./yscene.js";

const ME = "me";
const rect = (
  id: string,
  x: number,
  y: number,
  w = 20,
  h = 20,
  parent: string | null = null,
): Layer => ({ id, kind: "rect", parent, box: { x, y, w, h } });

function setup(layers: Layer[]) {
  const doc = new Y.Doc();
  for (const layer of layers) applyOp(doc, { op: "create", layer }, "load");
  const undo = sceneUndo(doc, ME);
  const run = (ops: SceneOp[]) =>
    doc.transact(() => ops.forEach((op) => applyOp(doc, op, ME)), ME);
  return { doc, undo, run, scene: () => readScene(doc) };
}

const box = (s: ReturnType<typeof setup>, id: string) =>
  s.scene().layers[id]!.box;

describe("align", () => {
  it("aligns several layers to the edges and centres of the box around them", () => {
    const s = setup([
      rect("a", 0, 0),
      rect("b", 50, 30, 40, 10),
      rect("c", 100, 10, 10, 60),
    ]);
    s.run(alignOps(s.scene(), ["a", "b", "c"], "top"));
    expect(["a", "b", "c"].map((id) => box(s, id).y)).toEqual([0, 0, 0]);
    s.run(alignOps(s.scene(), ["a", "b", "c"], "right"));
    expect(["a", "b", "c"].map((id) => box(s, id).x + box(s, id).w)).toEqual([
      110, 110, 110,
    ]);
    s.run(alignOps(s.scene(), ["a", "b", "c"], "vcenter"));
    expect(
      ["a", "b", "c"].map((id) => box(s, id).y + box(s, id).h / 2),
    ).toEqual([30, 30, 30]);
  });

  it("aligns across frames by canvas position, and a single layer to its frame; locked layers stay", () => {
    const f: Layer = {
      id: "f",
      kind: "frame",
      parent: null,
      box: { x: 100, y: 100, w: 200, h: 200 },
    };
    const s = setup([
      f,
      rect("in", 10, 10, 20, 20, "f"),
      rect("out", 0, 0),
      { ...rect("lk", 500, 0), locked: true },
    ]);
    s.run(alignOps(s.scene(), ["in", "out"], "left"));
    expect(box(s, "in").x).toBe(-100); // canvas x 0, inside a frame at 100
    s.run(alignOps(s.scene(), ["in"], "right"));
    expect(box(s, "in").x).toBe(180);
    s.run(alignOps(s.scene(), ["out", "lk"], "left"));
    expect(box(s, "lk").x).toBe(500);
    expect(alignOps(s.scene(), ["out"], "left")).toEqual([]);
  });
});

describe("distribute", () => {
  it("makes equal gaps, keeping the first and last; needs three", () => {
    const s = setup([
      rect("a", 0, 0, 10),
      rect("b", 15, 40, 30),
      rect("c", 100, 5, 20),
    ]);
    expect(distributeOps(s.scene(), ["a", "c"], "h")).toEqual([]);
    s.run(distributeOps(s.scene(), ["c", "a", "b"], "h"));
    expect([box(s, "a").x, box(s, "b").x, box(s, "c").x]).toEqual([0, 40, 100]);
    s.run(distributeOps(s.scene(), ["a", "b", "c"], "v"));
    expect(box(s, "c").y).toBe(20);
  });
});

describe("z-order", () => {
  const ids = (s: ReturnType<typeof setup>) => s.scene().children[""];
  it("front, back, forward and backward keep the picked layers' own order", () => {
    const s = setup(["a", "b", "c", "d"].map((id, i) => rect(id, i * 30, 0)));
    s.run(zOrderOps(s.scene(), ["a", "b"], "front"));
    expect(ids(s)).toEqual(["c", "d", "a", "b"]);
    s.run(zOrderOps(s.scene(), ["b"], "back"));
    expect(ids(s)).toEqual(["b", "c", "d", "a"]);
    s.run(zOrderOps(s.scene(), ["b", "c"], "forward"));
    expect(ids(s)).toEqual(["d", "b", "c", "a"]);
    s.run(zOrderOps(s.scene(), ["a"], "backward"));
    expect(ids(s)).toEqual(["d", "b", "a", "c"]);
    expect(zOrderOps(s.scene(), ["d"], "back")).toEqual([]);
  });
});

describe("group and ungroup", () => {
  it("groups at the topmost one's place, keeps canvas positions, and one undo takes back only the group", () => {
    const s = setup([
      rect("a", 0, 0),
      rect("x", 300, 300),
      rect("b", 50, 30, 40, 10),
      rect("c", 100, 10, 10, 60),
    ]);
    s.run(distributeOps(s.scene(), ["a", "b", "c"], "h"));
    s.run(alignOps(s.scene(), ["a", "b", "c"], "top"));
    const arranged = readScene(s.doc);
    s.run(groupOps(s.scene(), ["c", "a", "b"], "g"));
    const sc = s.scene();
    expect(sc.layers.g).toMatchObject({
      kind: "frame",
      name: GROUP_NAME,
      box: { x: 0, y: 0, w: 110, h: 60 },
    });
    expect(sc.children[""]).toEqual(["x", "g"]);
    expect(sc.children.g).toEqual(["a", "b", "c"]);
    expect(sc.layers.g!.style).toBeUndefined();
    s.undo.undo();
    expect(s.scene()).toEqual(arranged);
  });

  it("ungroup puts the children back at the group's place and position", () => {
    const f: Layer = {
      id: "f",
      kind: "frame",
      parent: null,
      box: { x: 100, y: 100, w: 400, h: 400 },
    };
    const s = setup([
      f,
      rect("a", 10, 10, 20, 20, "f"),
      rect("b", 60, 40, 20, 20, "f"),
      rect("z", 0, 0, 5, 5, "f"),
    ]);
    s.run(groupOps(s.scene(), ["a", "b"], "g"));
    expect(s.scene().children.f).toEqual(["g", "z"]);
    s.run(ungroupOps(s.scene(), ["g"]));
    const sc = s.scene();
    expect(sc.layers.g).toBeUndefined();
    expect(sc.children.f).toEqual(["a", "b", "z"]);
    expect(sc.layers.a!.box).toMatchObject({ x: 10, y: 10 });
    expect(sc.layers.b!.parent).toBe("f");
    expect(ungroupOps(s.scene(), ["f"])).toEqual([]); // a drawn frame is not a group
  });

  it("won't group layers from different parents or notes", () => {
    const f: Layer = {
      id: "f",
      kind: "frame",
      parent: null,
      box: { x: 0, y: 0, w: 100, h: 100 },
    };
    const s = setup([f, rect("a", 0, 0, 10, 10, "f"), rect("b", 200, 0)]);
    expect(groupOps(s.scene(), ["a", "b"])).toEqual([]);
  });
});

describe("duplicate", () => {
  it("copies with children, right above each original, offset; one undo step", () => {
    const f: Layer = {
      id: "f",
      kind: "frame",
      parent: null,
      box: { x: 0, y: 0, w: 100, h: 100 },
    };
    const s = setup([
      f,
      rect("k", 5, 5, 10, 10, "f"),
      rect("a", 200, 0),
      rect("top", 300, 0),
    ]);
    let n = 0;
    const { ops, ids } = duplicateOps(
      s.scene(),
      ["a", "f", "k"],
      { x: 10, y: 10 },
      () => `n${n++}`,
    );
    s.run(ops);
    const sc = s.scene();
    expect(sc.children[""]).toEqual(["f", ids[1], "a", ids[0], "top"]);
    expect(sc.layers[ids[1]!]!.box).toMatchObject({ x: 10, y: 10 });
    expect(sc.children[ids[1]!]).toHaveLength(1); // k came with its frame, once
    expect(sc.layers[sc.children[ids[1]!]![0]!]!.box).toMatchObject({
      x: 5,
      y: 5,
    });
    s.undo.undo();
    expect(s.scene().children[""]).toEqual(["f", "a", "top"]);
  });
});

describe("Layers panel tree ops", () => {
  const frame = (
    id: string,
    x: number,
    y: number,
    parent: string | null = null,
  ): Layer => ({ id, kind: "frame", parent, box: { x, y, w: 200, h: 200 } });

  it("drops a layer into another frame under exactly one parent, keeping its place on the canvas, in one undo step", () => {
    const s = setup([
      frame("f1", 0, 0),
      frame("f2", 300, 0),
      rect("r", 10, 20, 20, 20, "f1"),
    ]);
    s.run(treeDropOps(s.scene(), "r", "f2", "inside"));
    const sc = s.scene();
    expect(sc.layers.r!.parent).toBe("f2");
    expect(sc.children.f1 ?? []).not.toContain("r");
    expect(sc.children.f2).toEqual(["r"]);
    expect(sc.layers.r!.box).toMatchObject({ x: -290, y: 20 });
    s.undo.undo();
    expect(s.scene().layers.r!.parent).toBe("f1");
    expect(s.scene().children.f2 ?? []).toEqual([]);
  });

  it("reorders above and below a sibling (the panel lists topmost first)", () => {
    const s = setup([rect("a", 0, 0), rect("b", 0, 0), rect("c", 0, 0)]);
    s.run(treeDropOps(s.scene(), "a", "c", "above"));
    expect(s.scene().children[""]).toEqual(["b", "c", "a"]);
    s.run(treeDropOps(s.scene(), "a", "b", "below"));
    expect(s.scene().children[""]).toEqual(["a", "b", "c"]);
    expect(treeDropOps(s.scene(), "a", "b", "below")).toEqual([]);
  });

  it("never puts a frame under itself, a layer into a non-frame, or a note into a frame", () => {
    const s = setup([
      frame("f1", 0, 0),
      frame("f2", 10, 10, "f1"),
      rect("r", 0, 0),
    ]);
    expect(treeDropOps(s.scene(), "f1", "f2", "inside")).toEqual([]);
    expect(treeDropOps(s.scene(), "f1", "r", "inside")).toEqual([]);
    applyOp(
      s.doc,
      {
        op: "create",
        layer: {
          id: "n",
          kind: "note",
          parent: null,
          box: { x: 0, y: 0, w: 10, h: 10 },
          text: "hi",
          color: "yellow",
        } as Layer,
      },
      "load",
    );
    s.run(treeDropOps(s.scene(), "n", "f1", "inside"));
    expect(s.scene().layers.n!.parent).toBeNull();
  });

  it("hides and locks all picked layers, or clears the flag when all have it", () => {
    const s = setup([rect("a", 0, 0), { ...rect("b", 0, 0), hidden: true }]);
    s.run(toggleFlagOps(s.scene(), ["a", "b"], "hidden"));
    expect([s.scene().layers.a!.hidden, s.scene().layers.b!.hidden]).toEqual([
      true,
      true,
    ]);
    s.run(toggleFlagOps(s.scene(), ["a", "b"], "hidden"));
    expect([s.scene().layers.a!.hidden, s.scene().layers.b!.hidden]).toEqual([
      undefined,
      undefined,
    ]);
    s.run(toggleFlagOps(s.scene(), ["a"], "locked"));
    expect(s.scene().layers.a!.locked).toBe(true);
  });

  it("renames, and an empty name goes back to the kind", () => {
    const s = setup([rect("a", 0, 0)]);
    s.run(renameOps(s.scene(), "a", "  Hero  "));
    expect(s.scene().layers.a!.name).toBe("Hero");
    expect(renameOps(s.scene(), "a", "Hero")).toEqual([]);
    s.run(renameOps(s.scene(), "a", ""));
    expect(s.scene().layers.a!.name).toBeUndefined();
  });
});

describe("hitTest skipLocked", () => {
  it("skips a locked layer and what it holds only when asked", () => {
    const s = setup([
      {
        id: "f",
        kind: "frame",
        parent: null,
        box: { x: 0, y: 0, w: 100, h: 100 },
      },
      { ...rect("r", 10, 10, 20, 20, "f"), locked: true },
    ]);
    expect(hitTest(s.scene(), { x: 15, y: 15 })).toBe("r");
    expect(
      hitTest(s.scene(), { x: 15, y: 15 }, null, { x: 0, y: 0 }, 0, true),
    ).toBe("f");
  });
});

describe("copy and paste (WF-3)", () => {
  const frame = (
    id: string,
    x: number,
    y: number,
    w = 200,
    h = 200,
  ): Layer => ({ id, kind: "frame", parent: null, box: { x, y, w, h } });
  let n = 0;
  const ids = () => `p${n++}`;

  it("pastes into another frame at the same place in the frame, with everything inside, as new layers", () => {
    const s = setup([
      frame("f1", 0, 0),
      frame("f2", 400, 0),
      { ...frame("g", 10, 20, 50, 50), parent: "f1" },
      rect("in", 5, 5, 10, 10, "g"),
    ]);
    const clip = copyClip(s.scene(), ["g", "in"])!;
    expect(clip.ids).toEqual(["g"]); // what is inside goes with its parent, not twice
    const { ops, ids: made } = pasteOps(s.scene(), clip, "f2", ids);
    s.run(ops);
    const sc = s.scene();
    expect(sc.layers[made[0]!]!.parent).toBe("f2");
    expect(sc.layers[made[0]!]!.box).toMatchObject({ x: 10, y: 20 });
    expect(sc.children[made[0]!]!.length).toBe(1);
    expect(sc.layers.g!.parent).toBe("f1"); // the original stays
    s.undo.undo();
    expect(s.scene().layers[made[0]!]).toBeUndefined(); // one undo step
  });

  it("onto the canvas keeps the canvas place; from the canvas into a frame stays inside it; a note never enters a frame", () => {
    const s = setup([
      frame("f1", 100, 100),
      rect("in", 10, 10, 20, 20, "f1"),
      rect("top", 900, 900),
      {
        id: "nt",
        kind: "note",
        parent: null,
        box: { x: 0, y: 0, w: 10, h: 10 },
      } as Layer,
    ]);
    const out = pasteOps(s.scene(), copyClip(s.scene(), ["in"])!, null, ids);
    s.run(out.ops);
    expect(s.scene().layers[out.ids[0]!]).toMatchObject({
      parent: null,
      box: { x: 110, y: 110 },
    });
    const into = pasteOps(
      s.scene(),
      copyClip(s.scene(), ["top", "nt"])!,
      "f1",
      ids,
    );
    s.run(into.ops);
    const [r, nt] = into.ids.map((id) => s.scene().layers[id]!);
    expect(r).toMatchObject({ parent: "f1", box: { x: 180, y: 180 } }); // pulled inside the 200 px frame
    expect(nt!.parent).toBeNull();
  });
});
