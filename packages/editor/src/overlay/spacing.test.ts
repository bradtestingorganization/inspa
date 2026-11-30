// OV-6 spacing handles (master doc › E06 Overlay): the bands and stripes of a flex or grid container, and the value
// a drag gives (token to token, ⇧ any px).
import { describe, expect, it } from "vitest";
import type { Token } from "../inspector/fieldModel.js";
import { snapSpace, spaceLabel, spacingRegions } from "./SpacingHandles.js";

const scale: Token[] = [
  { name: "--space-2", value: "8px", px: 8 },
  { name: "--space-3", value: "12px", px: 12 },
  { name: "--space-4", value: "16px", px: 16 },
];

describe("snapSpace", () => {
  it("snaps to the nearest token on the scale", () => {
    const v = snapSpace(13.4, scale, false);
    expect(v.px).toBe(12);
    expect(v.token?.name).toBe("--space-3");
    expect(snapSpace(15, scale, false).px).toBe(16);
  });

  it("with ⇧ (free) it keeps any whole px, no token", () => {
    expect(snapSpace(13.4, scale, true)).toEqual({ px: 13 });
  });

  it("with no scale it keeps the px, and never goes below 0", () => {
    expect(snapSpace(21.6, [], false)).toEqual({ px: 22 });
    expect(snapSpace(-5, scale, true)).toEqual({ px: 0 });
  });
});

describe("spaceLabel", () => {
  it("names the token, or shows the bare px", () => {
    expect(spaceLabel(snapSpace(12, scale, false))).toBe("12 · space-3");
    expect(spaceLabel({ px: 13 })).toBe("13");
  });
});

describe("spacingRegions", () => {
  const box = { x: 0, y: 0, width: 200, height: 100 };
  const pad = { "padding-top": "10px", "padding-right": "20px", "padding-bottom": "10px", "padding-left": "20px" };

  it("draws a band per padded side", () => {
    const r = spacingRegions(box, { display: "block", ...pad }, []);
    expect(r.map((x) => x.key)).toEqual(["top", "bottom", "left", "right"]);
    expect(r.find((x) => x.key === "left")!.box).toEqual({ x: 0, y: 10, width: 20, height: 80 });
    expect(r.find((x) => x.key === "bottom")!.box).toEqual({ x: 0, y: 90, width: 200, height: 10 });
  });

  it("leaves out a zero band", () => {
    const r = spacingRegions(box, { display: "flex", "padding-top": "8px" }, []);
    expect(r.map((x) => x.key)).toEqual(["top"]);
  });

  it("a column's gaps are stripes across (axis y)", () => {
    const kids = [
      { x: 20, y: 10, width: 160, height: 30 },
      { x: 20, y: 52, width: 160, height: 30 },
    ];
    const r = spacingRegions(box, { display: "flex", gap: "12px" }, kids).filter((x) => x.kind === "gap");
    expect(r).toEqual([{ key: "gap0", kind: "gap", axis: "y", box: { x: 20, y: 40, width: 160, height: 12 }, px: 12 }]);
  });

  it("a row's gaps are stripes down (axis x), from the column gap", () => {
    const kids = [
      { x: 20, y: 10, width: 50, height: 30 },
      { x: 86, y: 10, width: 50, height: 30 },
    ];
    const r = spacingRegions(box, { display: "grid", gap: "8px 16px" }, kids).filter((x) => x.kind === "gap");
    expect(r).toEqual([{ key: "gap0", kind: "gap", axis: "x", box: { x: 70, y: 10, width: 16, height: 30 }, px: 16 }]);
  });

  it("a block (not flex or grid) has no gap stripes", () => {
    const kids = [
      { x: 0, y: 0, width: 100, height: 20 },
      { x: 0, y: 32, width: 100, height: 20 },
    ];
    expect(spacingRegions(box, { display: "block", gap: "12px" }, kids).filter((x) => x.kind === "gap")).toEqual([]);
  });
});
