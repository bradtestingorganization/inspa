import { describe, expect, it } from "vitest";
import { borderWidth, boxChange, boxModel, collapseSides, expandSides, setSide, sideLabel, stepSide } from "./boxSpacing.js";

const TOKENS = [
  { name: "--color-accent", value: "#2b59ff", file: "t.css" },
  { name: "--space-1", value: "4px", file: "t.css" },
  { name: "--space-2", value: "8px", file: "t.css" },
  { name: "--space-3", value: "12px", file: "t.css" },
  { name: "--space-4", value: "16px", file: "t.css" },
];

describe("expandSides / collapseSides (#311)", () => {
  it("expands 1-, 2-, 3- and 4-value shorthands to top/right/bottom/left", () => {
    expect(expandSides("8px")).toEqual(["8px", "8px", "8px", "8px"]);
    expect(expandSides("8px 16px")).toEqual(["8px", "16px", "8px", "16px"]);
    expect(expandSides("4px 8px 12px")).toEqual(["4px", "8px", "12px", "8px"]);
    expect(expandSides("1px 2px 3px 4px")).toEqual(["1px", "2px", "3px", "4px"]);
  });

  it("handles auto and var(...) parts", () => {
    expect(expandSides("auto")).toEqual(["auto", "auto", "auto", "auto"]);
    expect(expandSides("0 auto")).toEqual(["0", "auto", "0", "auto"]);
    expect(expandSides("var(--space-2, 8px) var(--space-4)")).toEqual(["var(--space-2, 8px)", "var(--space-4)", "var(--space-2, 8px)", "var(--space-4)"]);
  });

  it("is null for empty or over-long values", () => {
    expect(expandSides("")).toBeNull();
    expect(expandSides("1px 2px 3px 4px 5px")).toBeNull();
  });

  it("collapses to the shortest shorthand, round-tripping", () => {
    expect(collapseSides(["8px", "8px", "8px", "8px"])).toBe("8px");
    expect(collapseSides(["8px", "16px", "8px", "16px"])).toBe("8px 16px");
    expect(collapseSides(["4px", "8px", "12px", "8px"])).toBe("4px 8px 12px");
    expect(collapseSides(["1px", "2px", "3px", "4px"])).toBe("1px 2px 3px 4px");
    for (const v of ["8px", "8px 16px", "4px 8px 12px", "1px 2px 3px 4px", "0 auto"]) expect(collapseSides(expandSides(v)!)).toBe(v);
  });
});

describe("setSide / stepSide", () => {
  it("changes one side and keeps the others as they were", () => {
    expect(setSide("8px", "left", "var(--space-3)")).toBe("8px 8px 8px var(--space-3)");
    expect(setSide("8px 16px", "top", "4px")).toBe("4px 16px 8px");
    expect(setSide("0 auto", "bottom", "var(--space-2)")).toBe("0 auto var(--space-2)");
    expect(setSide("8px 16px", "right", "16px")).toBe("8px 16px");
  });

  it("steps one side along the spacing scale", () => {
    expect(stepSide("8px 16px", "top", TOKENS, 1)).toBe("var(--space-3) 16px 8px");
    expect(stepSide("8px 16px", "left", TOKENS, -1)).toBe("8px 16px 8px var(--space-3)");
    // A raw value between steps snaps to the next step in that direction.
    expect(stepSide("10px", "right", TOKENS, 1)).toBe("10px var(--space-3) 10px 10px");
    // From auto, + starts at the bottom of the scale.
    expect(stepSide("0 auto", "left", TOKENS, 1)).toBe("0 auto 0 var(--space-1)");
    // End of the scale: nothing to do.
    expect(stepSide("16px", "top", TOKENS, 1)).toBeUndefined();
    expect(stepSide("", "top", TOKENS, 1)).toBeUndefined();
  });
});

describe("sideLabel", () => {
  it("shows the token name for token references and for values equal to a token", () => {
    expect(sideLabel("padding", "var(--space-2)", TOKENS)).toEqual({ value: "var(--space-2)", token: "--space-2", text: "space-2" });
    expect(sideLabel("padding", "12px", TOKENS)).toEqual({ value: "12px", token: "--space-3", text: "space-3" });
  });

  it("marks raw off-scale values off-system with the nearest token", () => {
    const l = sideLabel("padding", "10px", TOKENS);
    expect(l.text).toBe("10");
    expect(l.token).toBeUndefined();
    expect(l.off).toBeTruthy();
    expect(l.off!.suggestion).toMatch(/^--space-(2|3)$/);
  });

  it("treats keywords and zero as on-system", () => {
    expect(sideLabel("margin", "auto", TOKENS)).toEqual({ value: "auto", text: "auto" });
    expect(sideLabel("margin", "0px", TOKENS)).toEqual({ value: "0px", text: "0" });
  });
});

describe("boxChange", () => {
  it("is a token change when every side is one token", () => {
    expect(boxChange("padding", "var(--space-3)", "8px", TOKENS)).toEqual({ prop: "padding", value: "var(--space-3)", token: "--space-3" });
  });
  it("is a plain value for a mixed shorthand, off-system when a side is", () => {
    expect(boxChange("padding", "8px 8px 8px var(--space-3)", "8px", TOKENS)).toEqual({ prop: "padding", value: "8px 8px 8px var(--space-3)" });
    expect(boxChange("padding", "8px 8px 8px 10px", "8px", TOKENS)).toEqual({ prop: "padding", value: "8px 8px 8px 10px", offSystem: true });
  });
  it("is null when back to the current value", () => {
    expect(boxChange("margin", "0px", "0px", TOKENS)).toBeNull();
  });
});

describe("boxModel", () => {
  it("builds the per-side view with border widths and content size", () => {
    const v = boxModel({ padding: "8px 16px", margin: "0px auto" }, { border: "1px solid rgb(0, 0, 0)", width: "120px", height: "32px" }, TOKENS);
    expect(v.padding!.map((s) => s.text)).toEqual(["space-2", "space-4", "space-2", "space-4"]);
    expect(v.margin!.map((s) => s.text)).toEqual(["0", "auto", "0", "auto"]);
    expect(v.border).toEqual(["1", "1", "1", "1"]);
    expect(v.content).toBe("120 × 32");
  });
  it("reads a border of style none as 0", () => {
    expect(borderWidth("0px none rgb(255, 255, 255)")).toBe("0px");
    expect(borderWidth("3px none red")).toBe("0px");
    expect(borderWidth("2px dashed red")).toBe("2px");
    expect(borderWidth("")).toBe("0px");
  });
});
