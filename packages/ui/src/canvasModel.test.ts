import { describe, expect, it } from "vitest";
import {
  SCREEN_GAP,
  sectionsOf,
  TITLE_BAR,
  type WorkspaceDoc,
  isFree,
  placeBox,
  placeScreen,
  type Bounds,
  type Screen,
  type PinnedState,
  parseDoc,
  putBackPinnedState,
  removePinnedState,
} from "./canvasModel.js";

const boxOf = (s: Screen): Bounds => ({ x: s.x, y: s.y - TITLE_BAR, w: s.w, h: s.h + TITLE_BAR });
const hit = (a: Bounds, b: Bounds) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** No two screens (title bars included) overlap. */
function expectNoOverlap(screens: Screen[], extra: Bounds[] = []) {
  const boxes = [...screens.map(boxOf), ...extra];
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) expect(hit(boxes[i]!, boxes[j]!), `boxes ${i} and ${j} overlap`).toBe(false);
}
const scr = (id: string, x: number, y: number, w = 1280, h = 800): Screen => ({ id, route: `/${id}`, viewport: "custom", x, y, w, h });

describe("placement (#522): new boxes never overlap screens or sections", () => {
  const D = 1280 + SCREEN_GAP; // one desktop screen plus the gap, across
  const V = 800 + TITLE_BAR + SCREEN_GAP; // and down

  it("goes right of the anchor when that's free", () => {
    const doc: WorkspaceDoc = { schemaVersion: 2, screens: [scr("a", 0, 0)] };
    expect(placeScreen(doc, { w: 1280, h: 800 }, doc.screens[0]!)).toEqual({ x: D, y: 0 });
  });

  it("right blocked: goes below the anchor", () => {
    const doc: WorkspaceDoc = { schemaVersion: 2, screens: [scr("a", 0, 0), scr("b", D, 0)] };
    expect(placeScreen(doc, { w: 1280, h: 800 }, doc.screens[0]!)).toEqual({ x: 0, y: V });
  });

  it("right and below blocked: the nearest free spot, never over anything", () => {
    // A boxed-in screen: neighbours right, below, and below-right.
    const doc: WorkspaceDoc = { schemaVersion: 2, screens: [scr("a", 0, 0), scr("b", D, 0), scr("c", 0, V), scr("d", D, V)] };
    const p = placeScreen(doc, { w: 1280, h: 800 }, doc.screens[0]!);
    expectNoOverlap([...doc.screens, scr("new", p.x, p.y)]);
    expect(isFree(boxOf(scr("new", p.x, p.y)), doc.screens.map(boxOf))).toBe(true);
    expect([p.x, p.y]).toEqual([0, 2 * V]); // the nearest free spot: under the column below it
  });

  it("placeBox honours a free preferred spot, and moves off a taken one", () => {
    const obs = [{ x: 0, y: 0, w: 100, h: 100 }];
    expect(placeBox(obs, { w: 50, h: 50 }, null, { x: 500, y: 500 })).toEqual({ x: 500, y: 500 });
    const p = placeBox(obs, { w: 50, h: 50 }, { x: 0, y: 0, w: 50, h: 50 }, { x: 10, y: 10 });
    expect(isFree({ ...p, w: 50, h: 50 }, obs)).toBe(true);
  });
});

describe("canvas model (#327)", () => {
  it("parses a server response and drops malformed screens", () => {
    const doc = parseDoc({
      workspace: {
        schemaVersion: 2,
        screens: [
          { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
          { id: "b", route: "x", viewport: "desktop", x: 0, y: 0, w: 1, h: 1 },
          { id: "c", route: "/c", viewport: "watch", x: 0, y: 0, w: 1, h: 1 },
        ],
      },
    });
    expect(doc.screens.map((s) => s.id)).toEqual(["a"]);
  });
});

describe("screen settings (#328)", () => {
  it("parses the new fields and a custom viewport", () => {
    const doc = parseDoc({ screens: [{ id: "a", route: "/", viewport: "custom", x: 0, y: 0, w: 900, h: 500, theme: "dark", dataState: "loading" }] });
    expect(doc.screens[0]).toEqual({ id: "a", route: "/", viewport: "custom", x: 0, y: 0, w: 900, h: 500, theme: "dark", dataState: "loading" });
  });
});

describe("sections, multi-select, align and distribute (#330)", () => {
  const two = (): WorkspaceDoc => ({
    schemaVersion: 2,
    screens: [
      { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "b", route: "/settings", viewport: "phone", x: 1500, y: 200, w: 390, h: 844 },
      { id: "c", route: "/invoices", viewport: "desktop", x: 5000, y: 3000, w: 1280, h: 800 },
    ],
  });

  it("parses sections from the server and drops bad members", () => {
    const doc = parseDoc({
      workspace: {
        ...two(),
        sections: [
          { id: "s1", name: "One", x: 0, y: 0, w: 10, h: 10, screens: ["a", "ghost"] },
          { id: "s2", name: "", x: 0, y: 0, w: 10, h: 10, screens: ["a", "b"] },
          { id: "s3", name: "Bad", x: "0", y: 0, w: 10, h: 10, screens: [] },
        ],
      },
    });
    expect(doc.sections).toEqual([
      { id: "s1", name: "One", x: 0, y: 0, w: 10, h: 10, screens: ["a"] },
      { id: "s2", name: "Section", x: 0, y: 0, w: 10, h: 10, screens: ["b"] },
    ]);
    expect(parseDoc({ workspace: two() }).sections).toBeUndefined();
  });
});

describe("workspace schema version 2 (#1375, #1377)", () => {
  it("keeps a screen's states, component nodes and a section's nodes; drops malformed ones", () => {
    const doc = parseDoc({
      schemaVersion: 2,
      screens: [{ id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, states: ["empty", "empty", "<b>", "loading"] }],
      sections: [
        { id: "sec1", name: "System", x: 0, y: 0, w: 10, h: 10, screens: [], components: ["c1", "ghost"] },
        { id: "sec2", name: "Other", x: 0, y: 0, w: 10, h: 10, screens: [], components: ["c1"] },
      ],
      components: [
        {
          id: "c1",
          name: "Button",
          file: "src/components/Button.tsx",
          x: 10,
          y: 20,
          w: 700,
          h: 400,
          rows: [
            { prop: "variant", values: ["primary", "primary", "secondary"] },
            { prop: "size", values: [] },
          ],
        },
        { id: "c1", name: "Dup", file: "src/Dup.tsx", x: 0, y: 0, w: 1, h: 1 },
        { id: "c2", name: "Card", file: "", x: 0, y: 0, w: 1, h: 1 },
        { id: "c3", name: "Pill", file: "src/Pill.tsx", x: 0, y: 0, w: 0, h: 1 },
      ],
    });
    expect(doc.screens[0]!.states).toEqual(["empty", "loading"]);
    expect(doc.components).toEqual([
      {
        id: "c1",
        name: "Button",
        file: "src/components/Button.tsx",
        x: 10,
        y: 20,
        w: 700,
        h: 400,
        rows: [{ prop: "variant", values: ["primary", "secondary"] }],
      },
    ]);
    expect(sectionsOf(doc).map((s) => s.components)).toEqual([["c1"], undefined]);
    // Round trip.
    expect(parseDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  });
});

describe("deleting a pinned state", () => {
  const pin = (n: number) => ({ id: `pin-p${n}`, name: `P${n}`, kind: "modal", route: "/a", recipe: { version: 1, steps: [] } }) as unknown as PinnedState;
  const doc: WorkspaceDoc = { schemaVersion: 2, screens: [{ ...scr("a", 0, 0), pinned: [pin(1), pin(2), pin(3)] }, scr("b", 9000, 0)] };
  const names = (d: WorkspaceDoc | null) => d?.screens[0]!.pinned?.map((p) => p.name);

  it("takes only that one, and undo puts it back in its place", () => {
    const without = removePinnedState(doc, "a", "pin-p2")!;
    expect(names(without)).toEqual(["P1", "P3"]);
    expect(names(putBackPinnedState(without, "a", pin(2), 1))).toEqual(["P1", "P2", "P3"]);
    expect(putBackPinnedState(doc, "a", pin(2), 1)).toBeNull();
    expect(removePinnedState(doc, "b", "pin-p2")).toBeNull();
  });

  it("leaves no empty list behind", () => {
    const one = removePinnedState({ ...doc, screens: [{ ...scr("a", 0, 0), pinned: [pin(1)] }] }, "a", "pin-p1")!;
    expect(one.screens[0]).not.toHaveProperty("pinned");
  });
});
