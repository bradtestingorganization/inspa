// The Design tab's data (#547): computed values read as tokens, padding from its longhands, and what a write puts in CSS.
import { describe, expect, it } from "vitest";
import {
  asField,
  boxFour,
  boxFrom,
  boxSides,
  boxUsed,
  createFoldMemory,
  cssOf,
  defaultOpen,
  fitSummary,
  foldSummary,
  normColour,
  paddingFrom,
  sharedStyles,
  sideChange,
  tokensOf,
  uneven,
} from "./designModel.js";
import { MIXED, type Token } from "./fieldModel.js";

const TOKENS: Token[] = [
  { name: "--space-1", value: "4px" },
  { name: "--space-3", value: "12px" },
  { name: "--radius-pill", value: "12px" },
  { name: "--color-danger", value: "#dc2626" },
];

// T-INS-02 (master doc › V3-07 Inspector › Sections): 44 px headers that fold; open by default are Applies to, Props
// and the section holding the last edited field; a folded header sums its values; the open set is kept per kind.
describe("T-INS-02 folds", () => {
  it("opens Applies to, Props and the last edited section for a component; the rest fold", () => {
    expect([...defaultOpen("component")].sort()).toEqual(["applies", "props"]);
    expect([...defaultOpen("component", "colour")].sort()).toEqual([
      "applies",
      "colour",
      "props",
    ]);
  });

  it("an element has no Applies to or Props: its Spacing opens instead", () => {
    expect([...defaultOpen("element")]).toEqual(["spacing"]);
    expect([...defaultOpen("element", "type")].sort()).toEqual([
      "spacing",
      "type",
    ]);
  });

  it("a folded header sums its values", () => {
    expect(foldSummary(["space-2", "space-0"])).toBe("space-2 · space-0");
    expect(foldSummary(["text-xs", "", "600"])).toBe("text-xs · 600");
    expect(foldSummary(["a", "b", "c", "d"])).toBe("a · b · c");
    expect(foldSummary([])).toBe("");
  });

  it("keeps the open set per kind", () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
    };
    const folds = createFoldMemory(storage);
    expect(folds.get("component")).toBeNull();
    folds.set("component", new Set(["applies", "type"]));
    expect([...(folds.get("component") ?? [])].sort()).toEqual([
      "applies",
      "type",
    ]);
    expect(folds.get("element")).toBeNull();
    // A new memory over the same storage (a reload) reads it back.
    expect(
      [...(createFoldMemory(storage).get("component") ?? [])].sort(),
    ).toEqual(["applies", "type"]);
    // Storage that throws (a private window) only forgets.
    const broken = createFoldMemory({
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    });
    expect(() => broken.set("component", new Set(["type"]))).not.toThrow();
    expect(broken.get("component")).toBeNull();
  });
});

describe("IN-7 four sides and margin", () => {
  const longhands = {
    "margin-top": "0px",
    "margin-right": "4px",
    "margin-bottom": "12px",
    "margin-left": "4px",
  };
  it("reads a box's four sides from its shorthand or its longhands", () => {
    expect(boxFour({ padding: "4px 12px" }, "padding")).toEqual({
      top: "4px",
      right: "12px",
      bottom: "4px",
      left: "12px",
    });
    expect(boxFour({ padding: "1px 2px 3px" }, "padding")).toEqual({
      top: "1px",
      right: "2px",
      bottom: "3px",
      left: "2px",
    });
    expect(boxFour(longhands, "margin")).toEqual({
      top: "0px",
      right: "4px",
      bottom: "12px",
      left: "4px",
    });
    expect(boxFour({}, "margin")).toEqual({
      top: "0px",
      right: "0px",
      bottom: "0px",
      left: "0px",
    });
  });
  it("checks the shortest from, and knows when X and Y can't say the box", () => {
    expect(boxFrom(longhands, "margin")).toBe("0px 4px 12px 4px");
    expect(
      boxFrom(
        {
          "margin-top": "4px",
          "margin-right": "0px",
          "margin-bottom": "4px",
          "margin-left": "0px",
        },
        "margin",
      ),
    ).toBe("4px 0px");
    expect(uneven(longhands, "margin")).toBe(true);
    expect(
      uneven(
        {
          "padding-top": "4px",
          "padding-right": "12px",
          "padding-bottom": "4px",
          "padding-left": "12px",
        },
        "padding",
      ),
    ).toBe(false);
    expect(boxUsed(longhands, "margin")).toBe(true);
    expect(
      boxUsed(
        {
          "margin-top": "0px",
          "margin-right": "0px",
          "margin-bottom": "0px",
          "margin-left": "0px",
        },
        "margin",
      ),
    ).toBe(false);
  });
  it("writes one side as the shorthand, keeping the other sides' tokens, and previews the declared values", () => {
    const s = {
      "padding-top": "4px",
      "padding-right": "12px",
      "padding-bottom": "4px",
      "padding-left": "12px",
    };
    expect(
      sideChange(s, "padding", "bottom", { token: TOKENS[1]! }, TOKENS),
    ).toEqual({
      prop: "padding",
      value: "var(--space-1) var(--space-3) var(--space-3) var(--space-3)",
      from: "4px 12px",
      preview: "4px 12px 12px 12px",
    });
    expect(
      sideChange(longhands, "margin", "top", { raw: "8px" }, TOKENS),
    ).toMatchObject({
      prop: "margin",
      value: "8px var(--space-1) var(--space-3) var(--space-1)",
      from: "0px 4px 12px 4px",
    });
  });
});

describe("design data", () => {
  it("keeps the tokens that fit a field", () => {
    expect(tokensOf("space", TOKENS).map((t) => t.name)).toEqual([
      "--space-1",
      "--space-3",
    ]);
    expect(tokensOf("colour", TOKENS).map((t) => t.name)).toEqual([
      "--color-danger",
    ]);
  });

  it("reads a computed value as the token it is", () => {
    const space = tokensOf("space", TOKENS);
    expect(asField("12px", space, "space")).toEqual({ token: TOKENS[1] });
    expect(asField("13px", space, "space")).toEqual({ raw: "13px" });
    expect(
      asField("rgb(220, 38, 38)", tokensOf("colour", TOKENS), "colour"),
    ).toEqual({ token: TOKENS[3] });
    expect(normColour("#fff")).toBe("rgb(255, 255, 255)");
  });

  it("reads padding from the shorthand or the longhands", () => {
    expect(boxSides({ padding: "4px 12px" })).toEqual({ y: "4px", x: "12px" });
    expect(boxSides({ "padding-top": "4px", "padding-right": "12px" })).toEqual(
      { y: "4px", x: "12px" },
    );
    expect(
      paddingFrom({
        "padding-top": "4px",
        "padding-right": "12px",
        "padding-bottom": "4px",
        "padding-left": "12px",
      }),
    ).toBe("4px 12px");
    expect(
      paddingFrom({
        "padding-top": "4px",
        "padding-right": "4px",
        "padding-bottom": "4px",
        "padding-left": "4px",
      }),
    ).toBe("4px");
  });

  it("writes a token as var(), and shares values across a selection", () => {
    expect(cssOf({ token: TOKENS[1]! })).toBe("var(--space-3)");
    expect(cssOf({ raw: "13px" })).toBe("13px");
    const read = (s: Record<string, string>) =>
      asField(s.gap, tokensOf("space", TOKENS), "space");
    expect(sharedStyles([{ gap: "4px" }, { gap: "4px" }], read)).toEqual({
      token: TOKENS[0],
    });
    expect(sharedStyles([{ gap: "4px" }, { gap: "12px" }], read)).toBe(MIXED);
  });
});

describe("fitSummary (AU-6, #1255): a folded summary that doesn't fit drops whole tokens and ends on +n", () => {
  const t = ["danger-soft", "danger", "text-xs"];
  it("keeps every token when they fit", () =>
    expect(fitSummary(t, 3)).toBe("danger-soft · danger · text-xs"));
  it("drops whole tokens from the end and says how many", () => {
    expect(fitSummary(t, 2)).toBe("danger-soft · danger · +1");
    expect(fitSummary(t, 1)).toBe("danger-soft · +2");
    expect(fitSummary(t, 0)).toBe("+3");
  });
  it("never cuts a token", () => {
    for (let k = 0; k <= t.length; k++)
      for (const part of fitSummary(t, k).split(" · "))
        expect([...t, "+1", "+2", "+3"]).toContain(part);
  });
});
