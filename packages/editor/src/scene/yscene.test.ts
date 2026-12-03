// DR-1: scene ops round-trip through canvas.json and Yjs, one op is one undo step, undo is per person.
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { type Layer, type SceneOp, SceneError, applySceneOps, emptyScene, sceneFromJson } from "@inspa/protocol";
import { applyOp, loadScene, readScene, saveScene, sceneUndo } from "./yscene.js";

const box = { x: 0, y: 0, w: 100, h: 50 };
const frame = (id: string, parent: string | null = null): Layer => ({ id, kind: "frame", parent, box });
const rect = (id: string, parent: string | null): Layer => ({ id, kind: "rect", parent, box });

const OPS: SceneOp[] = [
  { op: "create", layer: frame("f1") },
  { op: "create", layer: { id: "card", kind: "frame", parent: "f1", box, layout: { mode: "stack", direction: "row", gap: { token: "space-2" } } } },
  {
    op: "create",
    layer: {
      id: "t",
      kind: "text",
      parent: "f1",
      box,
      text: "Due in 14 days",
      bold: true,
      italic: true,
      underline: true,
      align: "right",
      listStyle: "number",
      href: "mailto:a@b.co",
    },
  },
  { op: "create", layer: { id: "b", kind: "component", parent: "card", box, component: "Button", props: { label: "Pay" } } },
  { op: "create", layer: { id: "n", kind: "note", parent: null, box, text: "Empty state?", color: "yellow" } },
  {
    op: "create",
    layer: {
      id: "a",
      kind: "arrow",
      parent: null,
      box,
      points: [
        [0, 0],
        [4, 4],
      ],
      from: "n",
      to: "f1",
    },
  },
  { op: "create", layer: rect("r", null) },
  { op: "update", id: "t", patch: { text: "Due soon", box: { ...box, x: 12 } } },
  { op: "move", id: "t", parent: "card", index: 0 },
  { op: "reorder", id: "r", index: 0 },
  { op: "create", layer: rect("tmp", "f1") },
  { op: "delete", id: "tmp" },
];

const build = (ops: SceneOp[], doc = new Y.Doc()) => {
  for (const op of ops) applyOp(doc, op, "me");
  return doc;
};

describe("scene in a Yjs doc", () => {
  it("gives the same scene as the protocol's reducer, op by op", () => {
    const doc = new Y.Doc();
    let pure = emptyScene();
    for (const op of OPS) {
      applyOp(doc, op);
      pure = applySceneOps(pure, [op]);
      expect(readScene(doc)).toEqual(pure);
    }
  });

  it("round-trips through canvas.json text and back into a doc", () => {
    const text = JSON.stringify(saveScene(build(OPS)), null, 2);
    const back = new Y.Doc();
    loadScene(back, JSON.parse(text));
    expect(readScene(back)).toEqual(readScene(build(OPS)));
    expect(JSON.stringify(saveScene(back), null, 2)).toBe(text);
    expect(readScene(back)).toEqual(sceneFromJson(JSON.parse(text)));
  });

  it("an invalid op throws and changes nothing", () => {
    const doc = build(OPS);
    const before = readScene(doc);
    expect(() => applyOp(doc, { op: "move", id: "f1", parent: "card" })).toThrow(SceneError);
    expect(() => applyOp(doc, { op: "update", id: "t", patch: { kind: "rect" } })).toThrow(SceneError);
    expect(readScene(doc)).toEqual(before);
  });

  it("merges two people's ops through updates", () => {
    const a = build(OPS.slice(0, 7));
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    applyOp(a, { op: "update", id: "r", patch: { name: "From A" } });
    applyOp(b, { op: "update", id: "r", patch: { box: { ...box, x: 5 } } });
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    expect(readScene(a)).toEqual(readScene(b));
    expect(readScene(a).layers["r"]).toMatchObject({ name: "From A", box: { x: 5 } });
  });
});

describe("undo", () => {
  it("one op is one undo step, and redo puts it back", () => {
    const doc = build(OPS);
    const undo = sceneUndo(doc, "me");
    const before = readScene(doc);
    applyOp(doc, { op: "delete", id: "f1" }, "me");
    expect(readScene(doc).layers["f1"]).toBeUndefined();
    undo.undo();
    expect(readScene(doc)).toEqual(before);
    undo.redo();
    expect(readScene(doc).layers["f1"]).toBeUndefined();
  });

  it("undoes only your own ops", () => {
    const doc = new Y.Doc();
    const mine = sceneUndo(doc, "me");
    applyOp(doc, { op: "create", layer: frame("mine") }, "me");
    applyOp(doc, { op: "create", layer: frame("theirs") }, "you");
    mine.undo();
    expect(Object.keys(readScene(doc).layers)).toEqual(["theirs"]);
    mine.undo();
    expect(Object.keys(readScene(doc).layers)).toEqual(["theirs"]);
  });
});
