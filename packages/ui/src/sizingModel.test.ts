import { describe, expect, it } from "vitest";
import { detectSizing, isMainAxis, parentLayout, sizingChanges, sizingProps, sizingUpdate, type ParentLayout, type SizingAxis } from "./sizingModel.js";

const ctx = (display: string, direction = "row", extra: Record<string, string> = {}) => ({
  "parent-display": display,
  "parent-flex-direction": direction,
  ...extra,
});

describe("parentLayout", () => {
  it("reads flex row/column, grid and block", () => {
    expect(parentLayout("flex", "row")).toBe("flex-row");
    expect(parentLayout("inline-flex", "row-reverse")).toBe("flex-row");
    expect(parentLayout("flex", "column")).toBe("flex-column");
    expect(parentLayout("flex", "column-reverse")).toBe("flex-column");
    expect(parentLayout("grid", "row")).toBe("grid");
    expect(parentLayout("inline-grid", undefined)).toBe("grid");
    expect(parentLayout("block", "row")).toBe("block");
    expect(parentLayout(undefined, undefined)).toBe("block");
  });

  it("knows the main axis of a flex parent", () => {
    expect(isMainAxis("width", "flex-row")).toBe(true);
    expect(isMainAxis("height", "flex-row")).toBe(false);
    expect(isMainAxis("height", "flex-column")).toBe(true);
    expect(isMainAxis("width", "flex-column")).toBe(false);
    expect(isMainAxis("width", "grid")).toBeNull();
  });
});

describe("sizingChanges: every parent layout x mode", () => {
  const cases: Array<[ParentLayout, SizingAxis, string, Array<{ prop: string; value: string }>]> = [
    ["flex-row", "width", "fill", [{ prop: "flex", value: "1 1 0" }, { prop: "min-width", value: "0" }]],
    ["flex-row", "height", "fill", [{ prop: "align-self", value: "stretch" }, { prop: "height", value: "auto" }]],
    ["flex-column", "height", "fill", [{ prop: "flex", value: "1 1 0" }, { prop: "min-height", value: "0" }]],
    ["flex-column", "width", "fill", [{ prop: "align-self", value: "stretch" }, { prop: "width", value: "auto" }]],
    ["block", "width", "fill", [{ prop: "width", value: "100%" }]],
    ["block", "height", "fill", [{ prop: "height", value: "100%" }]],
    ["grid", "width", "fill", [{ prop: "width", value: "100%" }]],
    ["grid", "height", "fill", [{ prop: "height", value: "100%" }]],
  ];
  for (const [layout, axis, mode, want] of cases) {
    it(`${layout} ${axis} ${mode}`, () => expect(sizingChanges(axis, "fill", layout)).toEqual(want));
  }

  for (const layout of ["flex-row", "flex-column", "grid", "block"] as const) {
    for (const axis of ["width", "height"] as const) {
      it(`${layout} ${axis} hug / fixed`, () => {
        expect(sizingChanges(axis, "hug", layout)).toEqual([{ prop: axis, value: "fit-content" }]);
        expect(sizingChanges(axis, "fixed", layout, { fixed: "var(--space-4)", token: "--space-4" })).toEqual([
          { prop: axis, value: "var(--space-4)", token: "--space-4" },
        ]);
        expect(sizingChanges(axis, "fixed", layout, { fixed: "" })).toEqual([]);
      });
    }
  }

  it("Hug / Fixed stop a filling flex item growing along the main axis", () => {
    expect(sizingChanges("width", "hug", "flex-row", { wasFill: true })).toEqual([
      { prop: "width", value: "fit-content" },
      { prop: "flex", value: "0 0 auto" },
    ]);
    expect(sizingChanges("height", "fixed", "flex-column", { fixed: "40px", wasFill: true })).toEqual([
      { prop: "height", value: "40px" },
      { prop: "flex", value: "0 0 auto" },
    ]);
    // Cross axis: a set size already beats stretch, nothing more to write.
    expect(sizingChanges("width", "hug", "flex-column", { wasFill: true })).toEqual([{ prop: "width", value: "fit-content" }]);
  });
});

describe("detectSizing", () => {
  it("flex main axis: grow > 0 is Fill", () => {
    expect(detectSizing("width", { ...ctx("flex"), width: "200px", flex: "1 1 0px" })).toBe("fill");
    expect(detectSizing("width", { ...ctx("flex"), width: "200px", "flex-grow": "1" })).toBe("fill");
    expect(detectSizing("width", { ...ctx("flex"), width: "200px", "flex-grow": "0" })).toBe("fixed");
    expect(detectSizing("height", { ...ctx("flex", "column"), height: "80px", "flex-grow": "2" })).toBe("fill");
  });

  it("flex cross axis: stretched and filling the parent is Fill", () => {
    const base = { ...ctx("flex", "row", { "parent-height": "48px", "outer-height": "48px" }), height: "48px" };
    expect(detectSizing("height", { ...base, "align-self": "auto", "parent-align-items": "normal" })).toBe("fill");
    expect(detectSizing("height", { ...base, "align-self": "stretch", "parent-align-items": "center" })).toBe("fill");
    expect(detectSizing("height", { ...base, "align-self": "auto", "parent-align-items": "center" })).toBe("fixed");
    expect(detectSizing("height", { ...base, "outer-height": "20px", "align-self": "stretch" })).toBe("fixed");
  });

  it("block / grid: 100% or an outer size matching the parent's content box is Fill", () => {
    expect(detectSizing("width", { ...ctx("block"), width: "100%" })).toBe("fill");
    expect(detectSizing("width", { ...ctx("block", "row", { "parent-width": "600px", "outer-width": "600.4px" }), width: "584px" })).toBe("fill");
    expect(detectSizing("width", { ...ctx("grid", "row", { "parent-width": "600px", "outer-width": "300px" }), width: "300px" })).toBe("fixed");
  });

  it("keyword sizes are Hug, lengths are Fixed", () => {
    expect(detectSizing("width", { ...ctx("block"), width: "auto" })).toBe("hug");
    expect(detectSizing("width", { ...ctx("flex"), width: "fit-content" })).toBe("hug");
    expect(detectSizing("width", { ...ctx("block"), width: "" })).toBe("hug");
    expect(detectSizing("width", { ...ctx("block"), width: "120px" })).toBe("fixed");
    expect(detectSizing("width", null)).toBe("hug");
  });

  it("a px box with no size in the app's CSS is Hug (#1133: the h1 page title)", () => {
    // The h1 in a block parent: Width fills, Height is its content's 29px with nothing setting it.
    const h1 = { ...ctx("block", "row", { "parent-width": "960px", "outer-width": "960px", "outer-height": "37px" }), width: "960px", height: "29px", "authored-width": "", "authored-height": "" };
    expect(detectSizing("width", h1)).toBe("fill");
    expect(detectSizing("height", h1)).toBe("hug");
    expect(detectSizing("height", { ...h1, "authored-height": "auto" })).toBe("hug");
    expect(detectSizing("height", { ...h1, "authored-height": "fit-content" })).toBe("hug");
    // A size in the CSS (a length or a token) is Fixed even when it equals the content.
    expect(detectSizing("height", { ...h1, "authored-height": "29px" })).toBe("fixed");
    expect(detectSizing("height", { ...h1, "authored-height": "var(--space-6)" })).toBe("fixed");
    // On a flex main axis a length flex-basis sizes it; on the cross axis it doesn't.
    const item = { ...ctx("flex", "row", { "parent-height": "48px", "outer-height": "20px", "parent-align-items": "center" }), width: "200px", height: "20px", "flex-grow": "0", "authored-width": "", "authored-height": "" };
    expect(detectSizing("width", item)).toBe("hug");
    expect(detectSizing("width", { ...item, "authored-flex-basis": "200px" })).toBe("fixed");
    expect(detectSizing("width", { ...item, "authored-flex-basis": "auto" })).toBe("hug");
    expect(detectSizing("height", { ...item, "authored-flex-basis": "200px" })).toBe("hug");
    // No authored facts (an older overlay): a px box stays Fixed.
    expect(detectSizing("height", { ...h1, "authored-height": undefined } as unknown as Record<string, string>)).toBe("fixed");
    // A pending size wins over the authored one.
    expect(detectSizing("height", h1, [{ prop: "height", value: "40px" }])).toBe("fixed");
  });

  it("pending changes win over the computed style", () => {
    const c = { ...ctx("flex"), width: "120px", "flex-grow": "0" };
    expect(detectSizing("width", c, sizingChanges("width", "fill", "flex-row"))).toBe("fill");
    expect(detectSizing("width", { ...c, "flex-grow": "1" }, sizingChanges("width", "hug", "flex-row", { wasFill: true }))).toBe("hug");
    const col = { ...ctx("flex", "column"), width: "120px" };
    expect(detectSizing("width", col, sizingChanges("width", "fill", "flex-column"))).toBe("fill");
    expect(detectSizing("width", ctx("block"), sizingChanges("width", "fill", "block"))).toBe("fill");
    expect(detectSizing("width", ctx("block"), [{ prop: "width", value: "var(--space-4)" }])).toBe("fixed");
  });
});

describe("sizingUpdate", () => {
  it("each axis owns its props: flex on the main axis, align-self on the cross axis", () => {
    expect(sizingProps("width", "flex-row")).toEqual(["width", "flex", "min-width"]);
    expect(sizingProps("height", "flex-row")).toEqual(["height", "align-self"]);
    expect(sizingProps("width", "block")).toEqual(["width"]);
  });

  it("sets the new mode's props and drops the stale ones", () => {
    const fill = sizingChanges("width", "fill", "flex-row");
    expect(sizingUpdate("width", "flex-row", fill, [])).toEqual([
      ["flex", { prop: "flex", value: "1 1 0" }],
      ["min-width", { prop: "min-width", value: "0" }],
    ]);
    const hug = sizingChanges("width", "hug", "flex-row");
    expect(sizingUpdate("width", "flex-row", hug, fill)).toEqual([
      ["width", { prop: "width", value: "fit-content" }],
      ["flex", null],
      ["min-width", null],
    ]);
    // Dropping everything (back to what the code does).
    expect(sizingUpdate("width", "flex-row", [], hug)).toEqual([["width", null]]);
  });
});
