import { describe, expect, it } from "vitest";
import { DEFAULT_VIEWPORTS, type AppViewports } from "./facts.js";
import { headerMode, headerSub, modeKey, modeOf, resizeLabel, snapStops, snapWidth } from "./header.js";

const VIEWPORTS: AppViewports = {
  breakpoints: [
    { name: "sm", width: 640, source: "tailwind-theme", file: "src/index.css" },
    { name: "md", width: 768, source: "tailwind-theme", file: "src/index.css" },
    { name: "lg", width: 1024, source: "tailwind-theme", file: "src/index.css" },
  ],
  presets: DEFAULT_VIEWPORTS.presets,
  darkMode: { has: false },
};

describe("frame header truncation (FR-2)", () => {
  it("shows the route and every chip from 260 px of frame on screen", () => {
    expect(headerMode(260, 1, false)).toEqual({ route: true, chips: "all" });
    expect(headerMode(1280, 0.5, false)).toEqual({ route: true, chips: "all" });
  });
  it("under 260 px keeps only the state chip", () => {
    expect(headerMode(259, 1, false)).toEqual({ route: true, chips: "state" });
  });
  it("under 200 px hides the route too", () => {
    expect(headerMode(200, 1, false).route).toBe(true);
    expect(headerMode(199, 1, false)).toEqual({ route: false, chips: "state" });
  });
  it("under 15% zoom shows the name only", () => {
    expect(headerMode(1000, 0.15, false)).toEqual({ route: true, chips: "all" });
    expect(headerMode(1000, 0.149, false)).toEqual({ route: false, chips: "none" });
  });
  it("Simple drops the route at any size", () => {
    expect(headerMode(1280, 1, true)).toEqual({ route: false, chips: "all" });
    expect(headerSub({ route: "/invoices" }, undefined, headerMode(1280, 1, true))).toBeNull();
  });
  it("a draft shows its file in place of a route, and nothing when it has none", () => {
    const mode = headerMode(1280, 1, false);
    expect(headerSub({ route: "", draft: true }, "inspa/drafts/empty-state.tsx", mode)).toBe("inspa/drafts/empty-state.tsx");
    expect(headerSub({ route: "", draft: true }, undefined, mode)).toBeNull();
    expect(headerSub({ route: "/invoices" }, "ignored.tsx", mode)).toBe("/invoices");
    // A pinned state names its screen in place of the route (FR-10).
    expect(headerSub({ route: "/invoices", parent: "Invoices" }, undefined, mode)).toBe("Invoices");
    expect(headerSub({ route: "/invoices", parent: "Invoices" }, undefined, headerMode(1280, 1, true))).toBeNull();
  });
  it("round-trips the mode through its selector key", () => {
    for (const m of [headerMode(100, 0.1, false), headerMode(230, 1, false), headerMode(1000, 1, false)]) expect(modeOf(modeKey(m))).toEqual(m);
  });
});

describe("viewport edge snap (FR-1)", () => {
  const stops = snapStops(VIEWPORTS, false);
  it("snaps to the nearest breakpoint within reach and says which", () => {
    expect(snapWidth(1000, stops)).toEqual({ width: 1024, stop: { name: "lg", width: 1024 } });
    expect(snapWidth(790, stops)).toEqual({ width: 768, stop: { name: "md", width: 768 } });
    expect(resizeLabel(768, 1024, stops, false)).toBe("md · 768 → lg 1024");
  });
  it("leaves a width far from every breakpoint as it is", () => {
    expect(snapWidth(1300.4, stops)).toEqual({ width: 1300, stop: null });
    expect(resizeLabel(1300, 1280, stops, false)).toBe("lg · 1300 → lg 1280");
  });
  it("Simple snaps to Phone, Tablet and Desktop and says those words", () => {
    const simple = snapStops(VIEWPORTS, true);
    expect(simple.map((s) => s.name)).toEqual(["Phone", "Tablet", "Desktop"]);
    expect(snapWidth(820, simple).width).toBe(834);
    expect(resizeLabel(834, 1440, simple, true)).toBe("Tablet → Desktop");
  });
  it("with no breakpoints, snaps to the presets", () => {
    expect(snapStops(DEFAULT_VIEWPORTS, false).map((s) => s.width)).toEqual([390, 834, 1440]);
  });
  it("with the presets for stops in Pro, names a width only when it is the preset's own", () => {
    const presets = snapStops(DEFAULT_VIEWPORTS, false);
    // Ledgerly has no breakpoints: a 1280 frame is not a Tablet because Tablet (834) is under it.
    expect(resizeLabel(1280, 1148, presets, false)).toBe("1280 → 1148");
    expect(resizeLabel(1280, 834, presets, false)).toBe("1280 → Tablet 834");
    expect(resizeLabel(1440, 1280, presets, false)).toBe("Desktop · 1440 → 1280");
    expect(resizeLabel(390, 834, presets, false)).toBe("Phone · 390 → Tablet 834");
  });
  it("a breakpoint still names every width from it up to the next", () => {
    expect(resizeLabel(900, 1100, stops, false)).toBe("md · 900 → lg 1100");
    expect(resizeLabel(500, 640, stops, false)).toBe("500 → sm 640");
  });
});
