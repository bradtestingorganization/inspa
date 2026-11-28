import { describe, expect, it } from "vitest";
import { frameLayout, MAX_ZOOM, MIN_ZOOM, stepZoom, viewportPreset } from "./viewport.js";

describe("frameLayout (#209)", () => {
  it("Fit fills the canvas at 100%", () => {
    expect(frameLayout("fit", 100)).toEqual({
      box: { width: "100%", height: "100%" },
      frame: { width: "100%", height: "100%" },
    });
  });

  it("lays a preset out at its real width and scales it", () => {
    expect(frameLayout("tablet", 100).frame.width).toBe("768px");
    expect(frameLayout("phone", 100).box.width).toBe("390px");
    const desk = frameLayout("desktop", 50);
    expect(desk.frame).toEqual({ width: "1280px", height: "calc(100% / 0.5)", transform: "scale(0.5)" });
    expect(desk.box.width).toBe("640px");
  });

  it("Fit at a zoom keeps filling the canvas: the frame is larger, then scaled down", () => {
    expect(frameLayout("fit", 200).frame).toEqual({
      width: "calc(100% / 2)",
      height: "calc(100% / 2)",
      transform: "scale(2)",
    });
  });
});

describe("stepZoom", () => {
  it("steps through 50–200% and clamps at the ends", () => {
    expect(stepZoom(100, 1)).toBe(125);
    expect(stepZoom(100, -1)).toBe(75);
    expect(stepZoom(MAX_ZOOM, 1)).toBe(MAX_ZOOM);
    expect(stepZoom(MIN_ZOOM, -1)).toBe(MIN_ZOOM);
  });
});

describe("resolution presets in the editor", () => {
  it("a preset's size id is a viewport at that preset's width; the old ids are unchanged", () => {
    expect(viewportPreset("tablet")).toEqual({ id: "tablet", label: "Tablet", width: 768 });
    expect(viewportPreset("fit")?.width).toBeUndefined();
    expect(viewportPreset("iphone-15")).toEqual({ id: "iphone-15", label: "iPhone 15", width: 393 });
    expect(viewportPreset("ipad-pro-13:landscape")).toEqual({ id: "ipad-pro-13:landscape", label: "iPad Pro 12.9 landscape", width: 1366 });
    expect(viewportPreset("nope")).toBeUndefined();
    expect(frameLayout("desktop-1920", 50).frame.width).toBe("1920px");
  });
});
