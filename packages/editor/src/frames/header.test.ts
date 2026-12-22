import { describe, expect, it } from "vitest";
import { DEFAULT_VIEWPORTS, type AppViewports } from "./facts.js";
import { placeBar } from "../selectionBar/barModel.js";
import {
  cleanRoute,
  HEADER_GAP,
  HEADER_H,
  headerLane,
  headerLaneOnScreen,
  headerMode,
  headerSub,
  modeKey,
  modeOf,
  resizeLabel,
  sizeThemeInMenu,
  snapStops,
  snapWidth,
} from "./header.js";

// V3-02 T-CV-03: every frame has its own 24 px header lane, 4 px above it, that nothing covers.
describe("the header lane (V3-02 T-CV-03)", () => {
  const f = { x: 100, y: 200, w: 1280, h: 800 };
  it("sits at frame.y − 28 in world space at 100%, 24 px tall", () => {
    expect(HEADER_H).toBe(24);
    expect(HEADER_GAP).toBe(4);
    expect(headerLane(f, 1)).toEqual({ x: 100, y: 172, w: 1280, h: 24 });
  });
  it("is 24 px tall on screen at 25%, 100% and 400% (counter-scaled), always 4 px above the frame", () => {
    for (const zoom of [0.25, 1, 4]) {
      const cam = { x: 30, y: -40, zoom };
      const r = headerLaneOnScreen(f, cam);
      expect(r.h).toBeCloseTo(24, 6);
      const frameTop = f.y * zoom + cam.y;
      expect(frameTop - (r.y + r.h)).toBeCloseTo(4, 6);
      expect(r.x).toBeCloseTo(f.x * zoom + cam.x, 6);
    }
  });
  it("never intersects the selection bar placeBar() puts on any selection in the frame (50 random selections)", () => {
    // A seeded walk so a failure reproduces.
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const win = { w: 1440, h: 900 };
    const safe = { top: 80, left: 76, right: 1416, bottom: 816 };
    for (let i = 0; i < 50; i++) {
      const zoom = 0.2 + rnd() * 0.9;
      const cam = { x: 76 + rnd() * 200, y: 120 + rnd() * 100, zoom };
      const header = headerLaneOnScreen(f, cam);
      const fx = f.x * zoom + cam.x;
      const fy = f.y * zoom + cam.y;
      const fw = f.w * zoom;
      const fh = f.h * zoom;
      // A selection anywhere in the frame, from a pill to the frame's root.
      const w = Math.max(8, rnd() * fw);
      const h = Math.max(8, rnd() * fh);
      const anchor = { x: fx + rnd() * (fw - w), y: i % 5 === 0 ? fy : fy + rnd() * (fh - h), w, h };
      const bar = { w: 160 + rnd() * 240, h: 36 };
      const p = placeBar(anchor, bar, win, zoom, { safe, frame: { x: fx, y: fy, w: fw, h: fh }, header });
      const apart = p.x + bar.w <= header.x || p.x >= header.x + header.w || p.y + bar.h <= header.y || p.y >= header.y + header.h;
      expect(apart, `selection ${i}: bar ${JSON.stringify(p)} vs header ${JSON.stringify(header)}`).toBe(true);
    }
  });
});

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
  it("shows the route and every chip from 440 px of frame on screen, the state chip and ⋯ from 260 px", () => {
    expect(headerMode(440, 1, false)).toEqual({ route: true, chips: "all" });
    // AU-4 (#1193): a 1280 frame at 24% is 307 px on screen; its chips collapse to the state chip and ⋯.
    expect(headerMode(1280 * 0.24, 0.24, false)).toEqual({ route: true, chips: "compact" });
    expect(headerMode(260, 1, false)).toEqual({ route: true, chips: "compact" });
    expect(headerMode(1280, 0.5, false)).toEqual({ route: true, chips: "all" });
  });
  it("under 260 px keeps only the state chip", () => {
    expect(headerMode(259, 1, false)).toEqual({ route: true, chips: "state" });
  });
  it("under 120 px hides the route too", () => {
    expect(headerMode(120, 1, false).route).toBe(true);
    expect(headerMode(119, 1, false).route).toBe(false);
  });
  it("under 200 px shrinks the state chip to its badge, and under 64 px shows the name only (#1412)", () => {
    expect(headerMode(200, 1, false)).toEqual({ route: true, chips: "state" });
    expect(headerMode(199, 1, false)).toEqual({ route: true, chips: "badge" });
    // A phone-width frame beside desktop ones at 24%: 390 px is 94 px on screen, narrower than the state chip's words.
    expect(headerMode(390 * 0.24, 0.24, false)).toEqual({ route: false, chips: "badge" });
    expect(headerMode(64, 1, false).chips).toBe("badge");
    expect(headerMode(63, 1, false)).toEqual({ route: false, chips: "none" });
  });
  it("puts Size and Theme in the frame menu whenever the header has no room for their chips (#1412)", () => {
    expect(sizeThemeInMenu(headerMode(440, 1, false).chips)).toBe(false);
    for (const w of [439, 307, 259, 94, 40]) expect(sizeThemeInMenu(headerMode(w, 1, false).chips), `${w} px`).toBe(true);
    expect(sizeThemeInMenu(headerMode(1000, 0.1, false).chips)).toBe(true);
  });
  it("under 15% zoom shows the name and route, no chips", () => {
    expect(headerMode(1000, 0.15, false)).toEqual({ route: true, chips: "all" });
    expect(headerMode(1000, 0.149, false)).toEqual({ route: true, chips: "none" });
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
    // AU-1: never the route twice; a readable name keeps its route beside it.
    expect(headerSub({ route: "/invoices", name: "/invoices" }, undefined, mode)).toBeNull();
    expect(headerSub({ route: "/invoices", name: "Invoices" }, undefined, mode)).toBe("/invoices");
    // A pinned state names its screen in place of the route (FR-10).
    expect(headerSub({ route: "/invoices", parent: "Invoices" }, undefined, mode)).toBe("Invoices");
    expect(headerSub({ route: "/invoices", parent: "Invoices" }, undefined, headerMode(1280, 1, true))).toBeNull();
  });
  it("round-trips the mode through its selector key", () => {
    for (const m of [headerMode(100, 0.1, false), headerMode(230, 1, false), headerMode(120, 1, false), headerMode(1000, 1, false)])
      expect(modeOf(modeKey(m))).toEqual(m);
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

describe("cleanRoute (SR-6: a new screen's route typed in its header)", () => {
  it("lower-cases, hyphenates gaps and keeps one leading slash", () => {
    expect(cleanRoute("Pricing plans")).toBe("/pricing-plans");
    expect(cleanRoute("/pricing")).toBe("/pricing");
    expect(cleanRoute("  //Team/ New Plans/ ")).toBe("/team/new-plans");
  });

  it("is empty for nothing a route can hold", () => {
    expect(cleanRoute("")).toBe("");
    expect(cleanRoute(" / ")).toBe("");
  });
});
