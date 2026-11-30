import { describe, expect, it } from "vitest";
import { HEADER_ROOM } from "../doc.js";
import { arrangeByFlow, COL_GAP, flowOrder, ROW_GAP } from "./arrange.js";
import {
  BUNDLE_GAP,
  bends,
  bundle,
  CLEARANCE,
  type Connector,
  type Point,
  FAINT,
  labelAt,
  labelShown,
  labelText,
  pathD,
  route,
  segmentHits,
  sourceDot,
  strengthOf,
  strokeOf,
  targetEntry,
} from "./connectors.js";
import {
  addNote,
  anchoredNote,
  frameOpacity,
  frameUnder,
  newFlow,
  notePosition,
  noteToComment,
  noteToPrompt,
  playStep,
  readFlows,
  screensFor,
  stepNumbers,
  writeFlow,
} from "./flows.js";

const pt = <T>(a: readonly T[], i: number): T => a[i] as T;
const A = { x: 0, y: 0, w: 400, h: 300 };
const B = { x: 600, y: 0, w: 400, h: 300 };

function clearOf(pts: { x: number; y: number }[], box: typeof A, pad: number) {
  const o = { x: box.x - pad + 1, y: box.y - HEADER_ROOM - pad + 1, w: box.w + 2 * pad - 2, h: box.h + HEADER_ROOM + 2 * pad - 2 };
  // The first and last segments leave and enter frames; check the rest.
  for (let i = 1; i < pts.length - 2; i++) if (segmentHits(pt(pts, i), pt(pts, i + 1), o)) return false;
  return true;
}

const link = (over: Partial<Connector> = {}): Connector => ({ id: "c1", kind: "link", from: "a", to: "b", text: "Globex row", found: "code", ...over });

describe("connector ends (FR-12)", () => {
  it("starts on the edge nearest the element", () => {
    expect(sourceDot(A, B, { x: 300, y: 100, w: 90, h: 16 }).side).toBe("right");
    expect(sourceDot(A, B, { x: 4, y: 100, w: 20, h: 16 }).side).toBe("left");
    expect(sourceDot(A, B, { x: 150, y: 280, w: 40, h: 16 }).side).toBe("bottom");
  });
  it("enters the target's left edge, or its top above the header", () => {
    expect(targetEntry(B, { x: 400, y: 100 }).side).toBe("left");
    const top = targetEntry({ x: 0, y: 600, w: 400, h: 300 }, { x: 200, y: 300 });
    expect(top.side).toBe("top");
    expect(top.p.y).toBe(600 - HEADER_ROOM);
  });
});

describe("router (FR-12)", () => {
  it("routes side by side frames with no bends when they line up", () => {
    const r = route(A, B, [A, B]);
    expect(pt(r, 0).x).toBe(400);
    expect(pt(r, r.length - 1).x).toBe(600);
    expect(bends(r)).toBeLessThanOrEqual(2);
  });
  it("keeps 16 px clear of a frame in the way, orthogonally", () => {
    const C = { x: 1200, y: 0, w: 400, h: 300 };
    const r = route(A, C, [A, B, C], { at: { x: 300, y: 100, w: 90, h: 16 } });
    expect(clearOf(r, B, CLEARANCE)).toBe(true);
    for (let i = 0; i < r.length - 1; i++) expect(pt(r, i).x === pt(r, i + 1).x || pt(r, i).y === pt(r, i + 1).y).toBe(true);
    expect(bends(r)).toBeLessThanOrEqual(4);
  });
  it("takes at most two bends between offset frames", () => {
    const D = { x: 600, y: 500, w: 400, h: 300 };
    expect(bends(route(A, D, [A, D]))).toBeLessThanOrEqual(2);
  });
  it("is straight frame to frame below 15% zoom", () => {
    const r = route(A, B, [A, B], { zoom: 0.1 });
    expect(r).toHaveLength(2);
    expect(r[0]).toEqual({ x: 400, y: 150 });
    expect(r[1]).toEqual({ x: 600, y: 150 });
  });
  it("re-routes when a frame moves", () => {
    const moved = { ...B, y: 500 };
    expect(route(A, moved, [A, moved])).not.toEqual(route(A, B, [A, B]));
  });
  it("bundles parallel interior segments 4 px apart", () => {
    const r1 = [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 50, y: 100 },
      { x: 100, y: 100 },
    ];
    const r2 = [
      { x: 0, y: 10 },
      { x: 50, y: 10 },
      { x: 50, y: 120 },
      { x: 100, y: 120 },
    ];
    const [b1, b2] = bundle([r1, r2]) as [Point[], Point[]];
    expect(Math.abs(pt(b1, 1).x - pt(b2, 1).x)).toBe(BUNDLE_GAP);
    expect(b1[0]).toEqual(r1[0]);
    expect(b2[3]).toEqual(r2[3]);
  });
  it("draws 8 px corners", () => {
    expect(
      pathD([
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ]),
    ).toBe("M0 0 L92 0 Q100 0 100 8 L100 100");
  });
});

describe("kind, strength and label (FR-12, FR-13)", () => {
  it("strokes each kind", () => {
    expect(strokeOf("link").dash).toBeNull();
    expect(strokeOf("redirect").dash).toBe("6 4");
    expect(strokeOf("opens").dash).toBe("2 3");
    expect(strokeOf("seen").opacity).toBe(0.5);
  });
  it("is full for the selected frame, 35% otherwise, all full with ⇧C; seen only in Interact", () => {
    expect(strengthOf(link(), { selectedFrame: "a" })).toBe(1);
    expect(strengthOf(link(), { selectedFrame: "z" })).toBe(FAINT);
    expect(strengthOf(link(), { showAll: true })).toBe(1);
    expect(strengthOf(link({ kind: "seen" }), { showAll: true })).toBe(0);
    expect(strengthOf(link({ kind: "seen" }), { showAll: true, interact: true })).toBe(0.5);
  });
  it("labels the longest segment's middle with text then kind", () => {
    expect(labelText(link())).toBe("Globex row · link");
    expect(
      labelAt([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 200 },
      ]),
    ).toEqual({ x: 10, y: 100 });
    expect(labelShown(link(), { zoom: 1 })).toBe(false);
    expect(labelShown(link(), { zoom: 1, hoveredConnector: "c1" })).toBe(true);
    expect(labelShown(link(), { zoom: 1, showAll: true })).toBe(true);
    expect(labelShown(link(), { zoom: 0.1, showAll: true })).toBe(false);
  });
});

describe("arrange by flow (FR-15)", () => {
  const f = (id: string, route: string, extra = {}) => ({ id, route, x: 999, y: 999, w: 400, h: 300, ...extra });
  const frames = [
    f("d", "/invoices/:id"),
    f("home", "/"),
    f("inv", "/invoices"),
    f("new", "/invoices/new"),
    f("pin", "/invoices/:id", { pinnedOf: "d" }),
    f("x", "/about"),
    f("draft", "", { draft: true }),
  ];
  const links = [
    { from: "home", to: "inv" },
    { from: "inv", to: "d" },
    { from: "inv", to: "new" },
  ];
  it("orders breadth first from /", () => {
    const { order, depth } = flowOrder(frames, links);
    expect(order).toEqual(["home", "inv", "d", "new"]);
    expect(depth.get("d")).toBe(2);
  });
  it("lays out one column per depth, 80 px and 120 px apart, pinned right, unlinked last, drafts below", () => {
    const p = arrangeByFlow(frames, links);
    expect(p.get("home")).toEqual({ x: 0, y: 0 });
    expect(p.get("inv")).toEqual({ x: 400 + COL_GAP, y: 0 });
    expect(p.get("d")).toEqual({ x: 2 * (400 + COL_GAP), y: 0 });
    expect(p.get("new")).toEqual({ x: 2 * (400 + COL_GAP), y: 300 + ROW_GAP });
    expect(p.get("pin")).toEqual({ x: 3 * (400 + COL_GAP), y: 0 });
    expect(p.get("x")?.x).toBe(4 * (400 + COL_GAP));
    expect(p.get("draft")).toEqual({ x: 0, y: 2 * 300 + 2 * ROW_GAP });
  });
  it("leaves hand-moved frames unless Rearrange everything", () => {
    const moved = frames.map((fr) => (fr.id === "inv" ? { ...fr, moved: true } : fr));
    expect(arrangeByFlow(moved, links).has("inv")).toBe(false);
    expect(arrangeByFlow(moved, links, { everything: true }).has("inv")).toBe(true);
  });
  it("follows the flow's steps first: a nav found in the code (every screen to every other) folds no step into one column", () => {
    const screens = [f("a", "/dashboard"), f("b", "/invoices"), f("c", "/customers")];
    const nav = screens.flatMap((s) => screens.filter((t) => t.id !== s.id).map((t) => ({ from: s.id, to: t.id, found: true })));
    const { order, depth } = flowOrder(screens, [...nav, { from: "a", to: "b" }, { from: "b", to: "c" }]);
    expect(order).toEqual(["a", "b", "c"]);
    expect([depth.get("b"), depth.get("c")]).toEqual([1, 2]);
    const p = arrangeByFlow(screens, [...nav, { from: "a", to: "b" }, { from: "b", to: "c" }]);
    expect([p.get("b"), p.get("c")]).toEqual([
      { x: 400 + COL_GAP, y: 0 },
      { x: 2 * (400 + COL_GAP), y: 0 },
    ]);
  });
  it("places a screen only a found link reaches after the steps, before the unlinked ones", () => {
    const screens = [f("a", "/"), f("b", "/invoices"), f("s", "/settings"), f("x", "/about")];
    const { order, depth } = flowOrder(screens, [
      { from: "a", to: "b" },
      { from: "b", to: "s", found: true },
    ]);
    expect(order).toEqual(["a", "b", "s"]);
    expect(depth.get("s")).toBe(2);
    const p = arrangeByFlow(screens, [
      { from: "a", to: "b" },
      { from: "b", to: "s", found: true },
    ]);
    expect(p.get("s")).toEqual({ x: 2 * (400 + COL_GAP), y: 0 });
    expect(p.get("x")).toEqual({ x: 3 * (400 + COL_GAP), y: 0 });
  });
});

describe("flows and notes (FR-14, FR-16)", () => {
  it("makes, picks and plays a flow", () => {
    const fl = newFlow("f1", "Get paid", ["a", "b", "a", "c"]);
    expect(fl.steps).toEqual(["a", "b", "c"]);
    expect(stepNumbers(fl).get("c")).toBe(3);
    expect(frameOpacity("z", fl)).toBe(0.3);
    expect(frameOpacity("a", fl)).toBe(1);
    expect(screensFor([{ id: "c" }, { id: "z" }, { id: "a" }], fl).map((s) => s.id)).toEqual(["a", "c"]);
    expect(playStep(fl, 2, "ArrowRight")).toBe(2);
    expect(playStep(fl, 0, "ArrowLeft")).toBe(0);
    expect(playStep(fl, 0, "ArrowRight")).toBe(1);
  });
  it("reads flows from canvas.json, dropping bad ones", () => {
    expect(readFlows({ flows: [{ id: "f", name: "F", screens: ["a", 3, "gone"] }, { id: 1 }] }, new Set(["a"]))).toEqual([
      { id: "f", name: "F", steps: ["a"] },
    ]);
    expect(readFlows(null)).toEqual([]);
    expect(readFlows({ flows: [writeFlow(newFlow("g", "Get paid", ["a", "b"]))] })[0]?.steps).toEqual(["a", "b"]);
  });
  it("anchors a note to the frame under it and moves with it", () => {
    const frames = [{ id: "a", ...A }];
    const n = addNote("n1", { x: 50, y: 60 }, frames, " Ask Maya ");
    expect(n.w).toBe(240);
    expect(n.anchor).toEqual({ frame: "a", dx: 50, dy: 60 });
    expect(notePosition(n, [{ id: "a", ...A, x: 100, y: 200 }])).toEqual({ x: 150, y: 260 });
    expect(addNote("n2", { x: -500, y: 0 }, frames).anchor).toBeUndefined();
    expect(noteToComment(n, frames)).toMatchObject({ frame: "a", x: 50, y: 60 });
    expect(noteToPrompt(n)).toBe("Ask Maya");
  });
  it("finds a stored note's anchor again from its corner: the topmost frame it is on", () => {
    const frames = [
      { id: "a", ...A },
      { id: "b", ...A, x: 40, y: 40 },
    ];
    expect(frameUnder({ x: 50, y: 50 }, frames)?.id).toBe("b");
    expect(frameUnder({ x: 10, y: 10 }, frames)?.id).toBe("a");
    expect(frameUnder({ x: -1, y: 10 }, frames)).toBeUndefined();
    const n = anchoredNote({ id: "n", text: "Hi", x: 50, y: 50, w: 300 }, frames);
    expect(n).toEqual({ id: "n", text: "Hi", x: 50, y: 50, w: 300, anchor: { frame: "b", dx: 10, dy: 10 } });
  });
});
