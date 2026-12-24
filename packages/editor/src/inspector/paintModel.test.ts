import { describe, expect, it } from "vitest";
import { addStop, gradientCss, parseGradient, parseShadow, shadowCss, widestGap } from "./paintModel.js";

describe("gradients", () => {
  it("reads what a browser computes, and writes it back", () => {
    const css = "linear-gradient(90deg, rgb(1, 2, 3), rgba(4, 5, 6, 0.5) 40%, oklch(0.7 0.1 200))";
    const g = parseGradient(css)!;
    expect(g).toMatchObject({ kind: "linear", angle: 90 });
    expect(g.stops.map((s) => s.at)).toEqual([0, 40, 100]);
    expect(gradientCss(g)).toBe(css);
    expect(gradientCss(g, (c) => (c === "rgb(1, 2, 3)" ? "var(--ink)" : c))).toContain("(90deg, var(--ink), rgba(");
  });

  it("fills in what the CSS leaves out", () => {
    expect(parseGradient("linear-gradient(rgb(1, 2, 3), red, blue)")).toMatchObject({ angle: 180, stops: [{ at: 0 }, { at: 50 }, { at: 100 }] });
    expect(parseGradient("linear-gradient(to right, red, blue 20%, green, pink)")!.stops.map((s) => s.at)).toEqual([0, 20, 60, 100]);
    expect(parseGradient("linear-gradient(-90deg, red 0% 50%, blue 50%)")).toMatchObject({ angle: 270, stops: [{ at: 0 }, { at: 50 }, { at: 50 }] });
  });

  it("keeps a radial one's shape, and how Tailwind blends", () => {
    for (const radial of ["radial-gradient(circle at 20% 30%, red, blue)", "radial-gradient(circle, red, blue)"])
      expect(gradientCss(parseGradient(radial)!)).toBe(radial);
    expect(gradientCss(parseGradient("linear-gradient(to right in oklab, red 0%, blue 100%)")!)).toBe("linear-gradient(90deg in oklab, red, blue)");
  });

  it("leaves pictures, patterns and several layers alone", () => {
    for (const v of [
      "none",
      "",
      undefined,
      'url("a.png")',
      "linear-gradient(red, blue), linear-gradient(red, blue)",
      "conic-gradient(red, blue)",
      "linear-gradient(red 10px, blue)",
      "linear-gradient(red, 30%, blue)",
    ])
      expect(parseGradient(v)).toBeNull();
  });

  it("adds a stop in the widest space, in the nearest colour, and writes them in order", () => {
    const g = parseGradient("linear-gradient(0deg, red 0%, blue 20%, green 100%)")!;
    expect(widestGap(g)).toBe(60);
    expect(gradientCss(addStop(g, 30))).toBe("linear-gradient(0deg, red, blue 20%, blue 30%, green)");
  });
});

describe("shadows", () => {
  it("reads one layer, without the clear ones Tailwind puts around it", () => {
    const s = parseShadow("rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0.1) 0px 4px 6px -1px")!;
    expect(s).toEqual({ x: 0, y: 4, blur: 6, spread: -1, color: "rgba(0, 0, 0, 0.1)", inset: false });
    expect(shadowCss(s)).toBe("0 4px 6px -1px rgba(0, 0, 0, 0.1)");
    expect(shadowCss(parseShadow("rgb(1, 2, 3) 1px 2px 3px 0px inset")!)).toBe("inset 1px 2px 3px rgb(1, 2, 3)");
  });

  it("leaves none, and more than one, alone", () => {
    for (const v of ["none", undefined, "red 0px 1px 2px 0px, blue 0px 3px 4px 0px"]) expect(parseShadow(v)).toBeNull();
  });
});
