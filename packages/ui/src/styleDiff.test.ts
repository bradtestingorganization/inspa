import { describe, expect, it } from "vitest";
import { groupStyles, shorthand, styleChanges } from "./styleDiff.js";

const sides = (prefix: string, [t, r, b, l]: string[]) => ({
  [`${prefix}-top`]: t!,
  [`${prefix}-right`]: r!,
  [`${prefix}-bottom`]: b!,
  [`${prefix}-left`]: l!,
});

describe("styleDiff (#188)", () => {
  it("writes four sides as CSS shorthand", () => {
    expect(shorthand(["8px", "8px", "8px", "8px"])).toBe("8px");
    expect(shorthand(["8px", "16px", "8px", "16px"])).toBe("8px 16px");
    expect(shorthand(["1px", "2px", "3px", "4px"])).toBe("1px 2px 3px 4px");
    expect(groupStyles({ ...sides("padding", ["4px", "4px", "4px", "4px"]), color: "red" })).toEqual({
      padding: "4px",
      color: "red",
    });
  });

  it("lists only the properties that changed, before → after, in the overlay's order", () => {
    const before = {
      height: "48px",
      ...sides("padding", ["12px", "16px", "12px", "16px"]),
      "background-color": "rgba(0, 0, 0, 0)",
      "font-size": "14px",
      "font-weight": "400",
    };
    const after = {
      height: "36px",
      ...sides("padding", ["8px", "16px", "8px", "16px"]),
      "background-color": "rgb(253, 230, 138)",
      "font-size": "14px",
      "font-weight": "600",
    };
    expect(styleChanges(before, after)).toEqual([
      { prop: "padding", before: "12px 16px", after: "8px 16px" },
      { prop: "height", before: "48px", after: "36px" },
      { prop: "background-color", before: "rgba(0, 0, 0, 0)", after: "rgb(253, 230, 138)" },
      { prop: "font-weight", before: "400", after: "600" },
    ]);
  });

  it("shows a property missing on one side as —, and nothing without both sides", () => {
    expect(styleChanges({ gap: "8px" }, {})).toEqual([{ prop: "gap", before: "8px", after: "—" }]);
    expect(styleChanges(undefined, { gap: "8px" })).toEqual([]);
    expect(styleChanges({ color: "red" }, { color: " red " })).toEqual([]);
  });
});
