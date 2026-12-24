// The Design tab's data (#547): computed values read as tokens, padding from its longhands, and what a write puts in CSS.
import { describe, expect, it } from "vitest";
import {
  asField,
  boxFour,
  boxFrom,
  cornerOf,
  cornerSteps,
  cssOf,
  hasShadow,
  hasStroke,
  normColour,
  opacityText,
  placeCss,
  placeOf,
  resolveTokens,
  sharedStyles,
  sideChange,
  cssSize,
  sizeMode,
  tokensOf,
} from "./designModel.js";
import { MIXED, type Token } from "./fieldModel.js";

const TOKENS: Token[] = [
  { name: "--space-1", value: "4px" },
  { name: "--space-3", value: "12px" },
  { name: "--radius-pill", value: "12px" },
  { name: "--color-danger", value: "#dc2626" },
];

describe("what the drawn sections read", () => {
  const RADII: Token[] = [
    { name: "--radius", value: "0.625rem" },
    { name: "--radius-sm", value: "calc(var(--radius) - 4px)" },
    { name: "--radius-lg", value: "var(--radius)" },
  ];

  it("follows aliases and calc() to a token's real value", () => {
    expect(resolveTokens(RADII).map((t) => t.value)).toEqual(["0.625rem", "6px", "0.625rem"]);
    expect(
      resolveTokens([
        { name: "--a", value: "var(--b)" },
        { name: "--b", value: "oklch(1 0 0)" },
      ])[0]!.value,
    ).toBe("oklch(1 0 0)");
    expect(resolveTokens([{ name: "--loop", value: "var(--loop)" }])[0]!.value).toBe("var(--loop)");
  });

  it("names the corners by the project's radii, 4, 8 and 12 where it has none", () => {
    const steps = cornerSteps(resolveTokens(RADII));
    expect(steps.medium).toEqual({ raw: "8px" });
    expect(cornerOf("6px", steps)).toBe("small");
    expect(cornerOf("8px", steps)).toBe("medium");
    expect(cornerOf("10px", steps)).toBe("large");
    expect(cornerOf("999px", steps)).toBe("full");
    // Tailwind's rounded-full, calc(infinity * 1px), as the browser says it.
    expect(cornerOf("3.35544e+07px", steps)).toBe("full");
    expect(cornerOf("5px", steps)).toBeNull();
  });

  it("says how opaque a colour is", () => {
    expect(["#fff", "#11223380", "rgba(0, 0, 0, 0)", "rgb(1, 2, 3)", "oklch(1 0 0 / 10%)", "oklch(1 0 0 / 0.5)", "transparent"].map(opacityText)).toEqual([
      "100%",
      "50%",
      "0%",
      "100%",
      "10%",
      "50%",
      "0%",
    ]);
    expect(opacityText("url(a.png)")).toBeNull();
  });

  it("knows a shadow and a stroke you can see", () => {
    expect(hasShadow("none")).toBe(false);
    expect(hasShadow("rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px")).toBe(false);
    expect(hasShadow("rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0.1) 0px 1px 2px 0px")).toBe(true);
    expect(hasStroke({ "border-top-width": "1px", "border-top-style": "solid" })).toBe(true);
    expect(hasStroke({ "border-top-width": "0px", "border-top-style": "solid" })).toBe(false);
  });

  it("tells hug, fill and fixed apart", () => {
    expect(sizeMode({ "authored-width": "240px" }, "width")).toBe("fixed");
    expect(sizeMode({ "authored-width": "100%" }, "width")).toBe("fill");
    expect(sizeMode({ "authored-width": "", display: "block", "outer-width": "800px", "parent-width": "800px" }, "width")).toBe("fill");
    // A box on the page is its CSS size plus the padding and borders that size leaves out.
    expect(cssSize({ "edges-width": "72px" }, "width", "1242px")).toBe("1170px");
    expect(cssSize({ "edges-width": "72px" }, "width", "40px")).toBe("0px");
    expect(cssSize({ "edges-width": "72px" }, "width", "100%")).toBe("100%");
    expect(cssSize({}, "width", "1242px")).toBe("1242px");
    expect(sizeMode({ "authored-width": "", display: "flex", "outer-width": "104px", "parent-width": "800px" }, "width")).toBe("hug");
  });

  it("places what is in a box, whichever way it runs", () => {
    expect(placeOf({ "flex-direction": "row", "justify-content": "center", "align-items": "flex-end" })).toEqual({ x: 1, y: 2 });
    expect(placeOf({ "flex-direction": "column", "justify-content": "center", "align-items": "flex-end" })).toEqual({ x: 2, y: 1 });
    expect(placeOf({ "flex-direction": "row", "justify-content": "space-between", "align-items": "center" })).toBeNull();
    expect(placeCss("column", 2, 1)).toEqual({ justify: "center", align: "flex-end" });
  });
});

describe("IN-7 four sides and margin", () => {
  const longhands = { "margin-top": "0px", "margin-right": "4px", "margin-bottom": "12px", "margin-left": "4px" };
  it("reads a box's four sides from its shorthand or its longhands", () => {
    expect(boxFour({ padding: "4px 12px" }, "padding")).toEqual({ top: "4px", right: "12px", bottom: "4px", left: "12px" });
    expect(boxFour({ padding: "1px 2px 3px" }, "padding")).toEqual({ top: "1px", right: "2px", bottom: "3px", left: "2px" });
    expect(boxFour(longhands, "margin")).toEqual({ top: "0px", right: "4px", bottom: "12px", left: "4px" });
    expect(boxFour({}, "margin")).toEqual({ top: "0px", right: "0px", bottom: "0px", left: "0px" });
  });
  it("checks the shortest from", () => {
    expect(boxFrom(longhands, "margin")).toBe("0px 4px 12px 4px");
    expect(boxFrom({ "margin-top": "4px", "margin-right": "0px", "margin-bottom": "4px", "margin-left": "0px" }, "margin")).toBe("4px 0px");
  });
  it("writes one side as the shorthand, keeping the other sides' tokens, and previews the declared values", () => {
    const s = { "padding-top": "4px", "padding-right": "12px", "padding-bottom": "4px", "padding-left": "12px" };
    expect(sideChange(s, "padding", "bottom", { token: TOKENS[1]! }, TOKENS)).toEqual({
      prop: "padding",
      value: "var(--space-1) var(--space-3) var(--space-3) var(--space-3)",
      from: "4px 12px",
      preview: "4px 12px 12px 12px",
    });
    expect(sideChange(longhands, "margin", "top", { raw: "8px" }, TOKENS)).toMatchObject({
      prop: "margin",
      value: "8px var(--space-1) var(--space-3) var(--space-1)",
      from: "0px 4px 12px 4px",
    });
  });
});

describe("design data", () => {
  it("keeps the tokens that fit a field", () => {
    expect(tokensOf("space", TOKENS).map((t) => t.name)).toEqual(["--space-1", "--space-3"]);
    expect(tokensOf("colour", TOKENS).map((t) => t.name)).toEqual(["--color-danger"]);
  });

  it("reads a computed value as the token it is", () => {
    const space = tokensOf("space", TOKENS);
    expect(asField("12px", space, "space")).toEqual({ token: TOKENS[1] });
    expect(asField("13px", space, "space")).toEqual({ raw: "13px" });
    expect(asField("rgb(220, 38, 38)", tokensOf("colour", TOKENS), "colour")).toEqual({ token: TOKENS[3] });
    expect(normColour("#fff")).toBe("rgb(255, 255, 255)");
    expect(normColour("oklch(21.6% 0.006 56.043)")).toBe(normColour("oklch(0.216 0.006 56.043)"));
    expect(normColour("oklch(50% 0.1 200 / 0.5)")).toBe("oklch(0.5 0.1 200 / 0.5)");
  });

  it("writes a token as var(), and shares values across a selection", () => {
    expect(cssOf({ token: TOKENS[1]! })).toBe("var(--space-3)");
    expect(cssOf({ raw: "13px" })).toBe("13px");
    const read = (s: Record<string, string>) => asField(s.gap, tokensOf("space", TOKENS), "space");
    expect(sharedStyles([{ gap: "4px" }, { gap: "4px" }], read)).toEqual({ token: TOKENS[0] });
    expect(sharedStyles([{ gap: "4px" }, { gap: "12px" }], read)).toBe(MIXED);
  });
});
