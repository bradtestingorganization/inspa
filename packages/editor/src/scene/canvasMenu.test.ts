import { describe, expect, it } from "vitest";
import type { Scene } from "@inspa/protocol";
import { draftOps, pasteOps, PASTE_MAX } from "./canvasMenu.js";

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
});
