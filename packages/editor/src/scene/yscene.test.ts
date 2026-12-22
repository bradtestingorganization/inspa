/// <reference types="vite/client" />
// DR-1: scene ops round-trip through canvas.json and Yjs, one op is one undo step, undo is per person.
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { type Layer, type SceneOp, SceneError, applySceneOps, emptyScene, sceneFromJson } from "@inspa/protocol";
import { applyOp, loadScene, migrateScene, readScene, saveScene, sceneUndo } from "./yscene.js";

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

// WF-1 (DR-1b): a layer's parent and its place among its siblings are one field, so concurrent moves can't split it.
describe("concurrent moves and reorders", () => {
  const fork = (base: Y.Doc, clientID: number) => {
    const doc = new Y.Doc();
    doc.clientID = clientID;
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(base));
    return doc;
  };
  const sync = (a: Y.Doc, b: Y.Doc) => {
    const fromA = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
    const fromB = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
    Y.applyUpdate(b, fromA);
    Y.applyUpdate(a, fromB);
  };
  /** Every layer is listed exactly once, under the parent its own `parent` names. */
  const expectOneParentEach = (doc: Y.Doc) => {
    const scene = readScene(doc);
    const listed = Object.entries(scene.children).flatMap(([parent, ids]) => ids.map((id) => [id, parent] as const));
    expect(listed.map(([id]) => id).sort()).toEqual(Object.keys(scene.layers).sort());
    for (const [id, parent] of listed) expect(scene.layers[id]!.parent ?? "").toBe(parent);
  };
  const base = () => {
    const doc = new Y.Doc();
    doc.clientID = 1;
    for (const op of [
      { op: "create", layer: frame("f1") },
      { op: "create", layer: frame("f2") },
      { op: "create", layer: frame("f3") },
      { op: "create", layer: rect("l", null) },
      { op: "create", layer: rect("a", "f1") },
      { op: "create", layer: rect("b", "f1") },
      { op: "create", layer: rect("c", "f1") },
    ] as SceneOp[])
      applyOp(doc, op);
    return doc;
  };

  it("two people move one layer to different parents: it ends under exactly one", () => {
    const a = fork(base(), 2);
    const b = fork(a, 3);
    applyOp(a, { op: "move", id: "l", parent: "f2" });
    applyOp(b, { op: "move", id: "l", parent: "f3", index: 0 });
    sync(a, b);
    expect(readScene(a)).toEqual(readScene(b));
    expectOneParentEach(a);
    expect(["f2", "f3"]).toContain(readScene(a).layers["l"]!.parent);
  });

  it("two people move one layer within and out of its parent: it ends in one place", () => {
    const a = fork(base(), 2);
    const b = fork(a, 3);
    applyOp(a, { op: "move", id: "a", parent: "f1", index: 2 });
    applyOp(b, { op: "move", id: "a", parent: null, index: 0 });
    sync(a, b);
    expect(readScene(a)).toEqual(readScene(b));
    expectOneParentEach(a);
  });

  it("two people reorder one layer: it is listed once, at one of the two places", () => {
    const a = fork(base(), 2);
    const b = fork(a, 3);
    applyOp(a, { op: "reorder", id: "a", index: 2 });
    applyOp(b, { op: "reorder", id: "a", index: 1 });
    sync(a, b);
    expect(readScene(a)).toEqual(readScene(b));
    expectOneParentEach(a);
    expect([
      ["b", "c", "a"],
      ["b", "a", "c"],
    ]).toContainEqual(readScene(a).children["f1"]);
  });

  it("two people reorder different layers of one frame: both docs agree and nothing is lost", () => {
    const a = fork(base(), 2);
    const b = fork(a, 3);
    applyOp(a, { op: "reorder", id: "c", index: 0 });
    applyOp(b, { op: "reorder", id: "a", index: 2 });
    sync(a, b);
    expect(readScene(a)).toEqual(readScene(b));
    expectOneParentEach(a);
    expect([...readScene(a).children["f1"]!].sort()).toEqual(["a", "b", "c"]);
  });

  it("two people add a layer at the same place: both docs list them in the same order", () => {
    const a = fork(base(), 2);
    const b = fork(a, 3);
    applyOp(a, { op: "create", layer: rect("x", "f1"), index: 1 });
    applyOp(b, { op: "create", layer: rect("y", "f1"), index: 1 });
    sync(a, b);
    expect(readScene(a)).toEqual(readScene(b));
    expectOneParentEach(a);
    // And a layer can still go between the two that landed on the same place.
    applyOp(a, { op: "create", layer: rect("z", "f1"), index: 2 });
    sync(a, b);
    expect(readScene(a)).toEqual(readScene(b));
    expect(readScene(a).children["f1"]).toEqual(["a", "x", "z", "y", "b", "c"]);
  });

  it("a layer moved into a frame someone else deleted is not lost: it lands on the canvas", () => {
    const a = fork(base(), 2);
    const b = fork(a, 3);
    applyOp(a, { op: "move", id: "l", parent: "f2" });
    applyOp(b, { op: "delete", id: "f2" });
    sync(a, b);
    expect(readScene(a)).toEqual(readScene(b));
    expect(saveScene(a).layers.map((l) => l.id)).toContain("l");
  });
});

// WF-1 (DR-1b): scenes saved before the order keys open exactly as they were.
describe("scenes from before WF-1", () => {
  const files = import.meta.glob("./fixtures/*", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  const fixture = (name: string) => files[`./fixtures/${name}`]!;

  it("a saved scene file opens unchanged and saves back byte for byte", () => {
    const text = fixture("scene-v1.json");
    const doc = new Y.Doc();
    loadScene(doc, JSON.parse(text));
    expect(readScene(doc)).toEqual(sceneFromJson(JSON.parse(text)));
    expect(JSON.stringify(saveScene(doc), null, 2) + "\n").toBe(text);
  });

  it("a doc with the old children arrays reads, migrates and keeps editing the same scene", () => {
    const old = new Y.Doc();
    Y.applyUpdate(
      old,
      Uint8Array.from(atob(fixture("scene-v1.yjs.b64").trim()), (c) => c.charCodeAt(0)),
    );
    expect(old.getMap("scene.children").size).toBeGreaterThan(0);
    const expected = sceneFromJson(JSON.parse(fixture("scene-v1.json")));
    // Read before migrating, without writing anything.
    expect(readScene(old)).toEqual(expected);
    expect(old.getMap("scene.children").size).toBeGreaterThan(0);
    migrateScene(old);
    expect(old.getMap("scene.children").size).toBe(0);
    expect(readScene(old)).toEqual(expected);
    expect(JSON.stringify(saveScene(old), null, 2) + "\n").toBe(fixture("scene-v1.json"));
    // Ops after the migration agree with the protocol's reducer.
    const ops: SceneOp[] = [
      { op: "reorder", id: "row1", index: 0 },
      { op: "move", id: "pay", parent: "side", index: 0 },
      { op: "create", layer: rect("row4", "list"), index: 1 },
      { op: "delete", id: "list" },
    ];
    let pure = expected;
    for (const op of ops) {
      applyOp(old, op);
      pure = applySceneOps(pure, [op]);
      expect(readScene(old).children).toMatchObject(Object.fromEntries(Object.entries(pure.children).filter(([, ids]) => ids.length)));
      expect(readScene(old).layers).toEqual(pure.layers);
    }
  });

  it("an old doc where two moves split a layer is repaired by its own parent field", () => {
    const base = new Y.Doc();
    const layers = base.getMap<Y.Map<unknown>>("scene.layers");
    const children = base.getMap<Y.Array<string>>("scene.children");
    base.transact(() => {
      for (const l of [frame("f1"), frame("f2"), rect("l", "f2")]) layers.set(l.id, new Y.Map(Object.entries(l)));
      const list = (ids: string[]) => Y.Array.from(ids);
      children.set("", list(["f1", "f2"]));
      children.set("f1", list(["l"])); // what the old layout could leave behind: listed under both frames
      children.set("f2", list(["l", "l"]));
    });
    expect(readScene(base).children).toEqual({ "": ["f1", "f2"], f2: ["l"] });
    migrateScene(base);
    expect(readScene(base).children).toEqual({ "": ["f1", "f2"], f2: ["l"] });
  });
});

describe("two people move two frames into each other", () => {
  it("neither frame nor what is in them is lost, and both docs agree", () => {
    const base = new Y.Doc();
    base.clientID = 1;
    for (const op of [
      { op: "create", layer: frame("f1") },
      { op: "create", layer: frame("f2") },
      { op: "create", layer: rect("a", "f1") },
      { op: "create", layer: rect("b", "f2") },
    ] as SceneOp[])
      applyOp(base, op);
    const a = new Y.Doc();
    a.clientID = 2;
    Y.applyUpdate(a, Y.encodeStateAsUpdate(base));
    const b = new Y.Doc();
    b.clientID = 3;
    Y.applyUpdate(b, Y.encodeStateAsUpdate(base));
    applyOp(a, { op: "move", id: "f1", parent: "f2" });
    applyOp(b, { op: "move", id: "f2", parent: "f1" });
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    expect(readScene(a)).toEqual(readScene(b));
    expect(
      saveScene(a)
        .layers.map((l) => l.id)
        .sort(),
    ).toEqual(["a", "b", "f1", "f2"]);
    expect(readScene(a).layers["f1"]!.parent).toBeNull();
    expect(readScene(a).layers["f2"]!.parent).toBe("f1");
    // And the scene keeps working: a move into either frame is checked and applied.
    applyOp(a, { op: "move", id: "a", parent: "f2" });
    expect(readScene(a).children["f2"]).toEqual(["b", "a"]);
  });
});
