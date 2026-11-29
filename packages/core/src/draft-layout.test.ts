import { describe, expect, it } from "vitest";
import { inferDraftLayout, type DraftLayoutNode, type DraftPlacement } from "./draft-layout.js";
import * as core from "./index.js";
import { tailwindTokens, themeFrom } from "./tailwind/theme.js";

const SPACE = [
  { name: "--space-1", value: "4px" },
  { name: "--space-2", value: "8px" },
  { name: "--space-4", value: "16px" },
  { name: "--space-6", value: "24px" },
  { name: "--space-8", value: "32px" },
  // Not spacing: never used for a gap.
  { name: "--radius-md", value: "16px" },
  { name: "--color-accent", value: "#4f46e5" },
];

const box = (id: string, x: number, y: number, width: number, height: number, component = "Card"): DraftPlacement => ({
  id,
  component,
  importPath: `@/components/${component}`,
  x,
  y,
  width,
  height,
});

/** The tree with each item as its id, for readable assertions. */
function shape(node: DraftLayoutNode): unknown {
  if (node.kind === "item") return node.placement.id;
  return { ...node, children: node.children.map(shape) };
}

const ids = (node: DraftLayoutNode): string[] => (node.kind === "item" ? [node.placement.id] : node.children.flatMap(ids));

describe("inferDraftLayout", () => {
  it("is public from @inspa/core", () => {
    expect(core.inferDraftLayout).toBe(inferDraftLayout);
  });

  it("makes 3 cards side by side one row with the nearest gap token", () => {
    const cards = [box("a", 0, 0, 200, 120), box("b", 224, 0, 200, 120), box("c", 448, 0, 200, 120)];
    const { root, offToken } = inferDraftLayout(cards, SPACE);
    expect(shape(root)).toEqual({ kind: "flex", direction: "row", gap: "--space-6", align: "start", justify: "start", children: ["a", "b", "c"] });
    expect(offToken).toEqual([]);
  });

  it("makes a heading above a row of 3 cards a column of [item, row]", () => {
    const placements = [
      box("c2", 216, 64, 200, 120),
      box("title", 0, 0, 400, 40, "Heading"),
      box("c1", 0, 64, 200, 120),
      box("c3", 432, 64, 200, 120),
    ];
    const { root, offToken } = inferDraftLayout(placements, SPACE);
    expect(shape(root)).toEqual({
      kind: "flex",
      direction: "column",
      gap: "--space-6",
      align: "start",
      justify: "start",
      children: ["title", { kind: "flex", direction: "row", gap: "--space-4", align: "start", justify: "start", children: ["c1", "c2", "c3"] }],
    });
    expect(offToken).toEqual([]);
  });

  it("makes 6 equal tiles in 2x3 a grid with 3 columns, row-major", () => {
    const tiles: DraftPlacement[] = [];
    for (let r = 0; r < 2; r++) for (let c = 0; c < 3; c++) tiles.push(box(`t${r}${c}`, c * 116, r * 116, 100, 100, "Tile"));
    const { root, offToken } = inferDraftLayout([...tiles].reverse(), SPACE);
    expect(shape(root)).toEqual({ kind: "grid", columns: 3, gap: "--space-4", children: ["t00", "t01", "t02", "t10", "t11", "t12"] });
    expect(offToken).toEqual([]);
  });

  it("finds a grid below a heading", () => {
    const tiles = [box("h", 0, 0, 300, 32, "Heading")];
    for (let r = 0; r < 2; r++) for (let c = 0; c < 3; c++) tiles.push(box(`t${r}${c}`, c * 108, 56 + r * 108, 100, 100, "Tile"));
    const { root } = inferDraftLayout(tiles, SPACE);
    expect(shape(root)).toMatchObject({
      kind: "flex",
      direction: "column",
      gap: "--space-6",
      children: ["h", { kind: "grid", columns: 3, gap: "--space-2" }],
    });
  });

  it("makes a sidebar beside a 2x2 grid a row of [item, grid]", () => {
    const items = [box("side", 0, 0, 200, 216, "Sidebar")];
    for (let r = 0; r < 2; r++) for (let c = 0; c < 2; c++) items.push(box(`t${r}${c}`, 216 + c * 116, r * 116, 100, 100, "Tile"));
    const { root, offToken } = inferDraftLayout(items, SPACE);
    expect(shape(root)).toEqual({
      kind: "flex",
      direction: "row",
      gap: "--space-4",
      align: "start",
      justify: "start",
      children: ["side", { kind: "grid", columns: 2, gap: "--space-4", children: ["t00", "t01", "t10", "t11"] }],
    });
    expect(offToken).toEqual([]);
  });

  it("snaps a 17px gap beside --space-4: 16px to space-4", () => {
    const { root, offToken } = inferDraftLayout([box("a", 0, 0, 100, 50), box("b", 117, 0, 100, 50)], SPACE);
    expect(root).toMatchObject({ kind: "flex", direction: "row", gap: "--space-4" });
    expect(offToken).toEqual([]);
  });

  it("snaps to the Tailwind spacing scale when given it as tokens", () => {
    const tw = tailwindTokens(themeFrom([], 4));
    const { root, offToken } = inferDraftLayout([box("a", 0, 0, 100, 50), box("b", 0, 70, 100, 50)], tw);
    expect(root).toMatchObject({ kind: "flex", direction: "column", gap: "--spacing-5" });
    expect(offToken).toEqual([]);
  });

  it("keeps overlapping boxes, in reading order", () => {
    const placements = [box("under", 40, 30, 200, 100), box("over", 0, 0, 200, 100), box("other", 20, 60, 50, 50)];
    const { root, offToken } = inferDraftLayout(placements, SPACE);
    expect(shape(root)).toEqual({ kind: "flex", direction: "column", gap: null, align: "start", justify: "start", children: ["over", "under", "other"] });
    expect(offToken).toEqual([]);
  });

  it("keeps an overlapping pair inside a larger arrangement", () => {
    const placements = [box("a", 0, 0, 100, 100), box("b", 50, 50, 100, 100), box("c", 0, 200, 100, 40)];
    const { root } = inferDraftLayout(placements, SPACE);
    expect(ids(root).sort()).toEqual(["a", "b", "c"]);
    expect(shape(root)).toMatchObject({ kind: "flex", direction: "column", gap: "--space-8", children: [{ children: ["a", "b"] }, "c"] });
  });

  it("lists offToken entries and puts no px in the tree when there are no spacing tokens", () => {
    const placements = [box("title", 24, 24, 400, 40), box("c1", 24, 88, 200, 120), box("c2", 240, 88, 200, 120)];
    const { root, offToken } = inferDraftLayout(placements, [{ name: "--color-accent", value: "#4f46e5" }]);
    expect(shape(root)).toEqual({
      kind: "flex",
      direction: "column",
      gap: null,
      align: "start",
      justify: "start",
      children: ["title", { kind: "flex", direction: "row", gap: null, align: "start", justify: "start", children: ["c1", "c2"] }],
    });
    expect(offToken).toEqual([
      { path: [], property: "gap", px: 24 },
      { path: [1], property: "gap", px: 16 },
      { path: [], property: "padding", px: 24 },
    ]);
  });

  it("pads the root by the content's inset from the draft's corner", () => {
    const { root } = inferDraftLayout([box("a", 33, 31, 100, 50), box("b", 33, 97, 100, 50)], SPACE);
    expect(root).toMatchObject({ kind: "flex", direction: "column", gap: "--space-4", padding: "--space-8" });
    const single = inferDraftLayout([box("solo", 16, 16, 100, 50)], SPACE).root;
    expect(shape(single)).toEqual({ kind: "flex", direction: "column", gap: null, align: "start", justify: "start", padding: "--space-4", children: ["solo"] });
  });

  it("reads cross-axis alignment from shared centres and end edges", () => {
    const centred = inferDraftLayout([box("a", 0, 0, 100, 100), box("b", 116, 25, 100, 50)], SPACE).root;
    expect(centred).toMatchObject({ direction: "row", align: "center" });
    const ends = inferDraftLayout([box("a", 0, 0, 200, 40), box("b", 100, 56, 100, 40)], SPACE).root;
    expect(ends).toMatchObject({ direction: "column", align: "end" });
  });

  it("gives the same tree for the same placements in any order, ties broken by id", () => {
    const placements = [box("b", 0, 0, 100, 100), box("a", 0, 0, 100, 100), box("c", 120, 0, 100, 100), box("d", 0, 140, 220, 40)];
    const first = inferDraftLayout(placements, SPACE);
    const again = inferDraftLayout([...placements].reverse(), SPACE);
    expect(again).toEqual(first);
    expect(ids(first.root)).toEqual(["a", "b", "c", "d"]);
  });

  it("gives an empty column for no placements", () => {
    expect(inferDraftLayout([], SPACE)).toEqual({
      root: { kind: "flex", direction: "column", gap: null, align: "start", justify: "start", children: [] },
      offToken: [],
    });
  });
});
