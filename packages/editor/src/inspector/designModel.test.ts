// The Design tab's data (#547): computed values read as tokens, padding from its longhands, and what a write puts in CSS.
import { describe, expect, it } from "vitest";
import { asField, boxSides, cssOf, normColour, paddingFrom, sharedStyles, tokensOf } from "./designModel.js";
import { MIXED, type Token } from "./fieldModel.js";

const TOKENS: Token[] = [
  { name: "--space-1", value: "4px" },
  { name: "--space-3", value: "12px" },
  { name: "--radius-pill", value: "12px" },
  { name: "--color-danger", value: "#dc2626" },
];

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
  });

  it("reads padding from the shorthand or the longhands", () => {
    expect(boxSides({ padding: "4px 12px" })).toEqual({ y: "4px", x: "12px" });
    expect(boxSides({ "padding-top": "4px", "padding-right": "12px" })).toEqual({ y: "4px", x: "12px" });
    expect(paddingFrom({ "padding-top": "4px", "padding-right": "12px", "padding-bottom": "4px", "padding-left": "12px" })).toBe("4px 12px");
    expect(paddingFrom({ "padding-top": "4px", "padding-right": "4px", "padding-bottom": "4px", "padding-left": "4px" })).toBe("4px");
  });

  it("writes a token as var(), and shares values across a selection", () => {
    expect(cssOf({ token: TOKENS[1]! })).toBe("var(--space-3)");
    expect(cssOf({ raw: "13px" })).toBe("13px");
    const read = (s: Record<string, string>) => asField(s.gap, tokensOf("space", TOKENS), "space");
    expect(sharedStyles([{ gap: "4px" }, { gap: "4px" }], read)).toEqual({ token: TOKENS[0] });
    expect(sharedStyles([{ gap: "4px" }, { gap: "12px" }], read)).toBe(MIXED);
  });
});
