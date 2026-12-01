import { describe, expect, it } from "vitest";
import {
  type Layer,
  type SceneOp,
  SceneError,
  applySceneOp,
  applySceneOps,
  emptyScene,
  isCanvasOnly,
  isSafeHref,
  sceneFromJson,
  sceneToJson,
  DraftPatchMessageSchema,
  DRAFT_HOST_VERSION,
} from "./index.js";

const box = { x: 0, y: 0, w: 100, h: 50 };
const frame = (id: string, parent: string | null = null): Layer => ({ id, kind: "frame", parent, box });
const rect = (id: string, parent: string | null): Layer => ({ id, kind: "rect", parent, box });

/** A scene exercising every kind of layer, nested, in z-order. */
const SAMPLE_OPS: SceneOp[] = [
  { op: "create", layer: frame("f1") },
  { op: "create", layer: { ...frame("card", "f1"), layout: { mode: "stack", direction: "column", gap: { token: "space-3" } } } },
  {
    op: "create",
    layer: {
      id: "t",
      kind: "text",
      parent: "f1",
      box,
      text: "Due in 14 days",
      typeStyle: { token: "Label" },
      bold: true,
      italic: true,
      underline: true,
      align: "center",
      listStyle: "bullet",
      href: "https://example.com/a",
    },
  },
  { op: "create", layer: { id: "btn", kind: "component", parent: "card", box, component: "Button", props: { label: "Pay" } } },
  { op: "create", layer: { id: "e", kind: "ellipse", parent: "f1", box, style: { fill: { value: "#e3e1da" } } } },
  { op: "create", layer: { id: "p", kind: "path", parent: "f1", box, d: "M0 0L10 10" } },
  { op: "create", layer: { id: "img", kind: "image", parent: "f1", box, src: "a.png" } },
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
        [10, 10],
      ],
      from: "n",
      to: "f1",
    },
  },
  {
    op: "create",
    layer: {
      id: "pc",
      kind: "pencil",
      parent: null,
      box,
      points: [
        [0, 0],
        [5, 5],
      ],
    },
  },
  {
    op: "create",
    layer: {
      id: "l",
      kind: "line",
      parent: null,
      box,
      points: [
        [0, 0],
        [9, 9],
      ],
    },
  },
  { op: "create", layer: rect("r", null) },
];

describe("scene ops", () => {
  const s = applySceneOps(emptyScene(), SAMPLE_OPS);

  it("builds a tree in z-order", () => {
    expect(s.children[""]).toEqual(["f1", "n", "a", "pc", "l", "r"]);
    expect(s.children["f1"]).toEqual(["card", "t", "e", "p", "img"]);
  });

  it("is pure", () => {
    const before = JSON.stringify(s);
    applySceneOp(s, { op: "delete", id: "f1" });
    expect(JSON.stringify(s)).toBe(before);
  });

  it("update changes fields, unset removes them, kind and parent are refused", () => {
    const u = applySceneOp(s, { op: "update", id: "e", patch: { box: { ...box, x: 9 } }, unset: ["style"] });
    expect(u.layers["e"]).toMatchObject({ box: { x: 9 } });
    expect(u.layers["e"]).not.toHaveProperty("style");
    expect(() => applySceneOp(s, { op: "update", id: "e", patch: { kind: "rect" } })).toThrow(SceneError);
    expect(() => applySceneOp(s, { op: "update", id: "e", patch: { parent: null } })).toThrow(SceneError);
    expect(() => applySceneOp(s, { op: "update", id: "e", patch: { box: { x: "no" } } })).toThrow(SceneError);
  });

  it("move reparents, reorder reorders, delete takes the subtree", () => {
    const m = applySceneOp(s, { op: "move", id: "t", parent: "card", index: 0 });
    expect(m.children["card"]).toEqual(["t", "btn"]);
    expect(m.layers["t"]?.parent).toBe("card");
    expect(m.children["f1"]).not.toContain("t");
    const r = applySceneOp(s, { op: "reorder", id: "r", index: 0 });
    expect(r.children[""]?.[0]).toBe("r");
    const d = applySceneOp(s, { op: "delete", id: "card" });
    expect(Object.keys(d.layers)).not.toContain("btn");
    expect(d.children["card"]).toBeUndefined();
  });

  it("refuses ops that would break the tree", () => {
    expect(() => applySceneOp(s, { op: "create", layer: frame("f1") })).toThrow(/exists/);
    expect(() => applySceneOp(s, { op: "create", layer: rect("x", "ghost") })).toThrow(/no parent/);
    expect(() => applySceneOp(s, { op: "create", layer: rect("x", "e") })).toThrow(/not a frame/);
    expect(() => applySceneOp(s, { op: "move", id: "f1", parent: "card" })).toThrow(/under itself/);
    expect(() => applySceneOp(s, { op: "delete", id: "nope" })).toThrow(SceneError);
  });
});

describe("canvas-only", () => {
  const s = applySceneOps(emptyScene(), SAMPLE_OPS);
  it("what is inside a top-level frame is UI; notes, pencil and loose layers are not", () => {
    for (const id of ["f1", "card", "btn", "t", "e", "p", "img"]) expect(isCanvasOnly(s, id), id).toBe(false);
    for (const id of ["n", "a", "pc", "l", "r"]) expect(isCanvasOnly(s, id), id).toBe(true);
  });
  it("a note dropped into a frame stays canvas-only, and so does a flagged layer", () => {
    const m = applySceneOp(s, { op: "move", id: "n", parent: "f1" });
    expect(isCanvasOnly(m, "n")).toBe(true);
    const f = applySceneOp(s, { op: "update", id: "e", patch: { canvasOnly: true } });
    expect(isCanvasOnly(f, "e")).toBe(true);
  });
});

describe("text styling", () => {
  const t = { id: "t", kind: "text", parent: null, box, text: "a\nb" } as const;
  it("old text layers (no style fields) still parse", () => {
    expect(sceneFromJson({ version: 1, layers: [t] }).layers.t).toEqual(t);
  });
  it("href takes http(s), mailto and relative targets only", () => {
    for (const h of ["https://a.co", "http://a.co/x?y=1", "mailto:a@b.co", "/pricing", "./a", "../a", "#top"]) expect(isSafeHref(h), h).toBe(true);
    for (const h of ["javascript:alert(1)", "data:text/html,x", "//evil.com", "ftp://a.co", "https://", "a b", "example.com", ""])
      expect(isSafeHref(h), h).toBe(false);
    expect(() => applySceneOp(applySceneOps(emptyScene(), [{ op: "create", layer: t }]), { op: "update", id: "t", patch: { href: "javascript:x" } })).toThrow();
  });
  it("update sets and unsets the fields", () => {
    const a = applySceneOps(emptyScene(), [
      { op: "create", layer: t },
      { op: "update", id: "t", patch: { bold: true, align: "right", listStyle: "number" } },
    ]);
    expect(a.layers.t).toMatchObject({ bold: true, align: "right", listStyle: "number" });
    expect(applySceneOp(a, { op: "update", id: "t", patch: {}, unset: ["bold"] }).layers.t).not.toHaveProperty("bold");
    expect(() => applySceneOp(a, { op: "update", id: "t", patch: { align: "justify" } })).toThrow();
  });
});

describe("canvas.json", () => {
  const s = applySceneOps(emptyScene(), SAMPLE_OPS);
  it("round-trips through JSON text", () => {
    const text = JSON.stringify(sceneToJson(s), null, 2);
    expect(sceneFromJson(JSON.parse(text))).toEqual(s);
  });
  it("reads layers in any order but refuses a missing parent, a repeated id or a bad layer", () => {
    const j = sceneToJson(s);
    expect(sceneFromJson({ ...j, layers: [...j.layers].reverse() }).layers).toEqual(s.layers);
    expect(() => sceneFromJson({ ...j, layers: [rect("x", "ghost")] })).toThrow(/no parent/);
    expect(() => sceneFromJson({ ...j, layers: [frame("a"), frame("a")] })).toThrow(/exists/);
    expect(() => sceneFromJson({ version: 1, layers: [{ id: "a" }] })).toThrow(SceneError);
  });
});

describe("draft host messages", () => {
  it("a patch carries scene ops and a version", () => {
    const ok = DraftPatchMessageSchema.safeParse({ type: "inspa:draft-patch", host: DRAFT_HOST_VERSION, seq: 1, ops: SAMPLE_OPS });
    expect(ok.success).toBe(true);
    expect(DraftPatchMessageSchema.safeParse({ type: "inspa:draft-patch", host: 2, seq: 1, ops: [] }).success).toBe(false);
  });
});
