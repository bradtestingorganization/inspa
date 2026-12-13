/** Make this on a drawing (#1149): drawn layers as the sketch-drafts route's marks, the box gate, the frame under it, the name. */
import { SketchDraftMarkSchema } from "@inspa/protocol";
import type { Layer, Scene } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { drawnOver, hasBox, layerMark, marksBounds, sketchDraftName, toSketchDraftMarks } from "./sketchDraft.js";

const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

function sceneOf(layers: Layer[]): Scene {
  const children: Record<string, string[]> = {};
  for (const l of layers) (children[l.parent ?? ""] ??= []).push(l.id);
  return { layers: Object.fromEntries(layers.map((l) => [l.id, l])), children } as Scene;
}

const frame = { id: "f", name: "Frame", parent: null, kind: "frame", box: box(100, 100, 400, 300) } as Layer;
const rect = { id: "r", name: "Rectangle", parent: "f", kind: "rect", box: box(20, 30, 200, 80) } as Layer;
const label = { id: "t", name: "Text", parent: "f", kind: "text", text: " Sign up ", box: box(40, 50, 60, 20) } as Layer;
const pencil = {
  id: "p",
  name: "Pencil",
  parent: null,
  kind: "pencil",
  box: box(600, 100, 50, 20),
  points: [
    [0, 0],
    [10.4, 5],
    [50, 20],
  ],
} as Layer;
const arrow = {
  id: "a",
  name: "Arrow",
  parent: null,
  kind: "arrow",
  box: box(10, 10, 100, 50),
  points: [
    [0, 50],
    [100, 0],
  ],
} as Layer;
const note = { id: "n", name: "Sticky note", parent: null, kind: "note", text: "pay later", color: "yellow", box: box(700, 0, 120, 120) } as Layer;
const emptyNote = { ...note, id: "n2", text: "  " } as Layer;
const line = { ...arrow, id: "li", kind: "line" } as Layer;

const scene = sceneOf([frame, rect, label, pencil, arrow, note, emptyNote, line]);

describe("layerMark: drawn layers as route marks", () => {
  it("rect and frame are boxes in canvas px, the parents' offsets applied", () => {
    expect(layerMark(scene, frame)).toEqual({ kind: "box", x: 100, y: 100, w: 400, h: 300 });
    expect(layerMark(scene, rect)).toEqual({ kind: "box", x: 120, y: 130, w: 200, h: 80 });
  });

  it("line and arrow keep their two ends", () => {
    expect(layerMark(scene, arrow)).toEqual({ kind: "arrow", from: { x: 10, y: 60 }, to: { x: 110, y: 10 } });
    expect(layerMark(scene, line)?.kind).toBe("arrow");
  });

  it("a pencil stroke is a pen, its points on the canvas", () => {
    expect(layerMark(scene, pencil)).toEqual({
      kind: "pen",
      points: [
        { x: 600, y: 100 },
        { x: 610, y: 105 },
        { x: 650, y: 120 },
      ],
    });
  });

  it("a text is a text (its box, so the route draws it or reads it as a label) and a sticky note is a note; an empty one gives nothing", () => {
    const t = layerMark(scene, label);
    expect(t).toMatchObject({ kind: "text", text: "Sign up" });
    const r = layerMark(scene, rect) as { x: number; y: number; w: number; h: number };
    const tb = t as { x: number; y: number; w: number; h: number };
    const cx = tb.x + tb.w / 2;
    const cy = tb.y + tb.h / 2;
    expect(cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h).toBe(true);
    expect(layerMark(scene, note)).toMatchObject({ kind: "note", text: "pay later" });
    expect(layerMark(scene, emptyNote)).toBeNull();
  });

  it("every mark is one the route's schema takes", () => {
    for (const m of toSketchDraftMarks(scene, ["f", "p", "a", "n", "li"])) expect(SketchDraftMarkSchema.safeParse(m).success).toBe(true);
  });
});

describe("toSketchDraftMarks and hasBox", () => {
  it("a picked frame brings what is drawn in it, each once", () => {
    const marks = toSketchDraftMarks(scene, ["f", "r", "p"]);
    expect(marks.map((m) => m.kind)).toEqual(["box", "box", "text", "pen"]);
    expect(hasBox(marks)).toBe(true);
  });

  it("an arrow alone has no box: Make this hides (the route would refuse it, nothing-to-make)", () => {
    expect(hasBox(toSketchDraftMarks(scene, ["a"]))).toBe(false);
    expect(hasBox(toSketchDraftMarks(scene, ["n", "p"]))).toBe(false);
    expect(hasBox(toSketchDraftMarks(scene, []))).toBe(false);
  });

  it("hidden layers and unknown ids give nothing", () => {
    const s = sceneOf([{ ...rect, parent: null, hidden: true } as Layer]);
    expect(toSketchDraftMarks(s, ["r", "nope"])).toEqual([]);
  });
});

describe("drawnOver: the screen a drawing sits over", () => {
  const frames = [
    { id: "home", x: 0, y: 0, w: 1000, h: 800 },
    { id: "invoices", x: 1100, y: 0, w: 1000, h: 800 },
  ];
  it("the frame holding the centre of the drawing", () => {
    expect(drawnOver(frames, [{ kind: "box", x: 1200, y: 100, w: 300, h: 200 }])?.id).toBe("invoices");
    expect(drawnOver(frames, [{ kind: "box", x: 100, y: 100, w: 300, h: 200 }])?.id).toBe("home");
  });
  it("none on the bare canvas", () => {
    expect(drawnOver(frames, [{ kind: "box", x: 0, y: 2000, w: 100, h: 100 }])).toBeNull();
    expect(drawnOver(frames, [])).toBeNull();
  });
  it("bounds cover every kind of mark", () => {
    expect(
      marksBounds([
        { kind: "box", x: 10, y: 10, w: 10, h: 10 },
        { kind: "arrow", from: { x: 0, y: 5 }, to: { x: 40, y: 5 } },
        { kind: "pen", points: [{ x: 5, y: 50 }] },
        { kind: "note", at: { x: 60, y: 0 }, text: "x" },
      ]),
    ).toEqual({ x: 0, y: 0, w: 60, h: 50 });
  });
});

describe("sketchDraftName", () => {
  it("the frame's name, lower-case and hyphenated, with a suffix so it never collides", () => {
    expect(sketchDraftName("Invoices", "ab12")).toBe("invoices-ab12");
    expect(sketchDraftName("My Big  Frame!", "Z9")).toBe("my-big-frame-z9");
    expect(sketchDraftName("", "q")).toBe("sketch-q");
    expect(sketchDraftName("Invoices")).not.toBe(sketchDraftName("Invoices", "zzzz"));
    expect(sketchDraftName("x".repeat(60), "a1")).toMatch(/^x{24}-a1$/);
  });
});
