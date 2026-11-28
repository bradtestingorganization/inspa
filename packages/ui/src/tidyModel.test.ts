import { describe, expect, it } from "vitest";
import type { LayerNode } from "./protocol.js";
import { median, nearestSpacing, spacingText, tidyChanges, tidyItems, tidyPlan, type TidyItem } from "./tidyModel.js";

const TOKENS = [
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
  { name: "--space-3", value: "12px", file: "src/tokens.css" },
  { name: "--space-4", value: "16px", file: "src/tokens.css" },
  { name: "--color-ink", value: "#0e0f12", file: "src/tokens.css" },
];

/** Three cards stacked 100px tall, with 12 / 16 / 10px between them via margins. */
function column(parentDisplay = "flex", parentDirection = "column"): TidyItem[] {
  return [
    { key: "a", rect: { x: 0, y: 0, width: 200, height: 100 }, margin: "0px", parentDisplay, parentDirection, parent: "p" },
    { key: "b", rect: { x: 0, y: 112, width: 200, height: 100 }, margin: "12px 0px 0px", parentDisplay, parentDirection, parent: "p" },
    { key: "c", rect: { x: 0, y: 228, width: 200, height: 100 }, margin: "16px 0px 10px", parentDisplay, parentDirection, parent: "p" },
    { key: "d", rect: { x: 0, y: 338, width: 200, height: 100 }, margin: "0px", parentDisplay, parentDirection, parent: "p" },
  ];
}

describe("tidyPlan", () => {
  it("a flex column: spacings in order, the nearest token to the median, gap on the parent", () => {
    const plan = tidyPlan(column(), TOKENS);
    expect(plan).toMatchObject({ axis: "column", parent: "flex", order: ["a", "b", "c", "d"], spacings: [12, 16, 10], median: 12, token: "--space-3" });
    if ("reason" in plan) throw new Error(plan.reason);
    expect(plan.tokens.map((t) => t.name)).toEqual(["--space-2", "--space-3", "--space-4"]);
    expect(spacingText(plan.spacings)).toBe("12, 16, 10 px");
    const ch = tidyChanges(plan, column());
    expect(ch.parent).toEqual([{ prop: "gap", value: "var(--space-3)", token: "--space-3" }]);
    // b loses its top margin; c its top and bottom; a and d had none between.
    expect(ch.items).toEqual([
      { key: "b", change: { prop: "margin", value: "0px" } },
      { key: "c", change: { prop: "margin", value: "0px" } },
    ]);
  });

  it("a flex row, in visual order whatever the selection order; outer margins stay", () => {
    const items: TidyItem[] = [
      { key: "z", rect: { x: 140, y: 0, width: 60, height: 20 }, margin: "0px 4px 0px 20px", parentDisplay: "flex", parentDirection: "row", parent: "p" },
      { key: "y", rect: { x: 0, y: 0, width: 60, height: 20 }, margin: "0px 8px", parentDisplay: "flex", parentDirection: "row", parent: "p" },
      { key: "x", rect: { x: 68, y: 0, width: 50, height: 20 }, margin: "0px", parentDisplay: "flex", parentDirection: "row", parent: "p" },
    ];
    const plan = tidyPlan(items, TOKENS);
    if ("reason" in plan) throw new Error(plan.reason);
    expect(plan).toMatchObject({ axis: "row", order: ["y", "x", "z"], spacings: [8, 22], median: 15, token: "--space-4" });
    const ch = tidyChanges(plan, items, "--space-2");
    expect(ch.parent).toEqual([{ prop: "gap", value: "var(--space-2)", token: "--space-2" }]);
    expect(ch.items).toEqual([
      { key: "y", change: { prop: "margin", value: "0px 0px 0px 8px" } },
      { key: "z", change: { prop: "margin", value: "0px 4px 0px 0px" } },
    ]);
  });

  it("a block parent becomes a flex column with the gap", () => {
    const plan = tidyPlan(column("block", "row"), TOKENS);
    if ("reason" in plan) throw new Error(plan.reason);
    expect(plan).toMatchObject({ axis: "column", parent: "block" });
    expect(tidyChanges(plan, column("block", "row")).parent).toEqual([
      { prop: "display", value: "flex" },
      { prop: "flex-direction", value: "column" },
      { prop: "gap", value: "var(--space-3)", token: "--space-3" },
    ]);
  });

  it("a grid parent gets the gap on the selection's axis only", () => {
    const plan = tidyPlan(column("grid", ""), TOKENS);
    if ("reason" in plan) throw new Error(plan.reason);
    expect(tidyChanges(plan, column("grid", "")).parent).toEqual([{ prop: "row-gap", value: "var(--space-3)", token: "--space-3" }]);
  });

  it("refuses mixed parents, a wrapped selection, too few items, and no spacing tokens", () => {
    const mixed = column();
    mixed[2] = { ...mixed[2]!, parent: "q" };
    expect(tidyPlan(mixed, TOKENS)).toEqual({ reason: "The selected elements don't share a parent" });
    expect(tidyPlan(column().map((i) => ({ ...i, parent: null })), TOKENS)).toEqual({ reason: "The selected elements don't share a parent" });
    // A flex row whose items sit in a column (wrapped): not one axis.
    expect(tidyPlan(column("flex", "row"), TOKENS)).toHaveProperty("reason", "The selected elements aren't laid out in one row or column");
    const grid: TidyItem[] = [
      { key: "a", rect: { x: 0, y: 0, width: 50, height: 50 }, margin: "0px", parentDisplay: "grid", parent: "p" },
      { key: "b", rect: { x: 60, y: 0, width: 50, height: 50 }, margin: "0px", parentDisplay: "grid", parent: "p" },
      { key: "c", rect: { x: 0, y: 60, width: 50, height: 50 }, margin: "0px", parentDisplay: "grid", parent: "p" },
    ];
    expect(tidyPlan(grid, TOKENS)).toHaveProperty("reason", "The selected elements aren't laid out in one row or column");
    expect(tidyPlan(column().slice(0, 1), TOKENS)).toHaveProperty("reason");
    expect(tidyPlan(column(), [TOKENS[3]!])).toEqual({ reason: "This project has no spacing tokens to use as the gap" });
  });
});

describe("nearest token and median", () => {
  it("picks the nearest spacing token, the smaller one on a tie", () => {
    expect(nearestSpacing(13, TOKENS)?.name).toBe("--space-3");
    expect(nearestSpacing(14, TOKENS)?.name).toBe("--space-3");
    expect(nearestSpacing(15, TOKENS)?.name).toBe("--space-4");
    expect(nearestSpacing(0, TOKENS)?.name).toBe("--space-2");
    expect(nearestSpacing(40, TOKENS)?.name).toBe("--space-4");
    expect(nearestSpacing(8, [])).toBeUndefined();
    expect(median([12, 16, 10])).toBe(12);
    expect(median([8, 22])).toBe(15);
  });
});

describe("tidyItems", () => {
  const leaf = (id: string, src: string): LayerNode => ({ id, kind: "element", label: "div", component: "App", tag: "div", src, children: [] });
  const tree: LayerNode[] = [
    { id: "p", kind: "element", label: "section", component: "App", tag: "section", src: "src/App.tsx:5:3", children: [leaf("a", "src/App.tsx:6:5"), leaf("b", "src/App.tsx:7:5")] },
    { id: "q", kind: "element", label: "aside", component: "App", tag: "aside", src: "src/App.tsx:9:3", children: [leaf("c", "src/App.tsx:10:5")] },
  ];
  const rect = { x: 0, y: 0, width: 10, height: 10 };
  const style = { margin: "4px", "parent-display": "flex", "parent-flex-direction": "column" };

  it("pairs each element with its parent layer and computed facts", () => {
    const r = tidyItems(
      [{ src: "src/App.tsx:6:5", rect }, { src: "src/App.tsx:7:5", rect }],
      ["a", "b"],
      tree,
      { "src/App.tsx:6:5|": style, "src/App.tsx:7:5|": style },
    );
    expect(r?.parent?.id).toBe("p");
    expect(r?.items[1]).toEqual({ key: "src/App.tsx:7:5|", rect, margin: "4px", parentDisplay: "flex", parentDirection: "column", parent: "p" });
  });

  it("no shared parent across layers; null until every computed style is in", () => {
    const r = tidyItems([{ src: "src/App.tsx:6:5", rect }, { src: "src/App.tsx:10:5", rect }], ["a", "c"], tree, { "src/App.tsx:6:5|": style, "src/App.tsx:10:5|": style });
    expect(r?.parent).toBeNull();
    expect(r?.items.map((i) => i.parent)).toEqual(["p", "q"]);
    expect(tidyItems([{ src: "src/App.tsx:6:5", rect }], ["a"], tree, {})).toBeNull();
  });
});
