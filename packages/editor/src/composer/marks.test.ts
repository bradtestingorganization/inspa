// CM-6 (#1515): the marks drawn over live screens that a prompt takes.
import { describe, expect, it } from "vitest";
import type { Layer, Scene } from "@inspa/protocol";
import type { Frame } from "../doc.js";
import { markFrames, promptMarks } from "./marks.js";

const frame = (id: string, x: number, route = `/${id}`, draft = false): Frame => ({ id, name: id, route, x, y: 0, w: 400, h: 300, src: null, draft });
const FRAMES = [frame("invoices", 0), frame("customers", 500), frame("draft", 1000, "", true)];

function scene(layers: Layer[]): Scene {
  return {
    layers: Object.fromEntries(layers.map((l) => [l.id, l])),
    children: { "": layers.filter((l) => !l.parent).map((l) => l.id), ...Object.fromEntries(layers.filter((l) => l.parent).map((l) => [l.parent!, [l.id]])) },
  } as Scene;
}

const rect = (id: string, x: number, y = 20, parent: string | null = null): Layer => ({ id, kind: "rect", parent, box: { x, y, w: 40, h: 20 } });

describe("promptMarks (CM-6)", () => {
  it("takes the layers whose centre is on the frame, in its own px, numbered from 1", () => {
    const s = scene([
      rect("a", 10),
      { id: "n", kind: "note", parent: null, text: "  make   this bold ", box: { x: 520, y: 30, w: 100, h: 60 } },
      {
        id: "p",
        kind: "pencil",
        parent: null,
        points: [
          [0, 0],
          [30, 10],
        ],
        box: { x: 60, y: 100, w: 30, h: 10 },
      },
    ]);
    expect(promptMarks(s, FRAMES, ["invoices"])).toEqual([
      { n: 1, kind: "box", rect: { x: 10, y: 20, width: 40, height: 20 } },
      { n: 2, kind: "pen", rect: { x: 60, y: 100, width: 30, height: 10 } },
    ]);
    expect(promptMarks(s, FRAMES, ["customers"])).toEqual([{ n: 1, kind: "note", text: "make this bold", rect: { x: 20, y: 30, width: 100, height: 60 } }]);
  });

  it("leaves out marks off every live frame, on a draft, hidden, nested or drawn frames", () => {
    const s = scene([
      rect("off", 450),
      rect("onDraft", 1010),
      { ...rect("hidden", 10), hidden: true },
      { id: "f", kind: "frame", parent: null, box: { x: 0, y: 0, w: 100, h: 100 } },
      rect("child", 10, 20, "f"),
    ]);
    expect(promptMarks(s, FRAMES, ["invoices", "customers", "draft"])).toEqual([]);
  });

  it("maps arrows and text, and keeps at most 20", () => {
    const s = scene([
      {
        id: "ar",
        kind: "arrow",
        parent: null,
        points: [
          [0, 0],
          [50, 50],
        ],
        box: { x: 5, y: 5, w: 50, h: 50 },
      },
      { id: "t", kind: "text", parent: null, text: "Bigger", box: { x: 5, y: 80, w: 50, h: 20 } },
    ]);
    expect(promptMarks(s, FRAMES, ["invoices"]).map((m) => [m.kind, m.text])).toEqual([
      ["arrow", undefined],
      ["note", "Bigger"],
    ]);
    const many = scene(Array.from({ length: 25 }, (_, i) => rect(`r${i}`, 10)));
    expect(promptMarks(many, FRAMES, ["invoices"])).toHaveLength(20);
  });
});

describe("markFrames", () => {
  it("is the target's own frame when it is live, else every live screen", () => {
    expect(markFrames("customers", FRAMES)).toEqual(["customers"]);
    expect(markFrames("draft", FRAMES)).toEqual([]);
    expect(markFrames(null, FRAMES)).toEqual(["invoices", "customers"]);
  });
});
