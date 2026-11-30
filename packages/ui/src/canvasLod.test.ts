import { describe, expect, it } from "vitest";
import { planCanvasLod } from "./canvasLod.js";
import type { Screen } from "./canvasModel.js";

const screens: Screen[] = Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, route: `/p${i}`, viewport: "desktop", x: i * 1400, y: 0, w: 1280, h: 800 }));
const base = { screens, arrows: [], vw: 1440, vh: 900, focused: null, runnable: () => true, seen: new Map<string, number>(), now: 1000 };

describe("the classic canvas's level of detail (E03 SH-3)", () => {
  it("at 40% and up only the screens inside the camera plus a margin are live, at most 8", () => {
    const lod = planCanvasLod({ ...base, camera: { x: 0, y: 0, zoom: 0.5 } });
    expect(lod.tier).toBe("live");
    // The window shows s0 and s1; s2 is the one screen of margin.
    expect([...lod.live].sort()).toEqual(["s0", "s1", "s2"]);
    const wide = planCanvasLod({ ...base, vw: 20000, camera: { x: 0, y: 0, zoom: 1 } });
    expect(wide.live.size).toBe(8);
  });

  it("from 15 to 40% nothing runs: the snapshots show; below 15% they are named blocks", () => {
    const snap = planCanvasLod({ ...base, camera: { x: 0, y: 0, zoom: 0.25 } });
    expect(snap.live.size).toBe(0);
    expect(snap.block).toBe(false);
    const block = planCanvasLod({ ...base, camera: { x: 0, y: 0, zoom: 0.1 } });
    expect(block.live.size).toBe(0);
    expect(block.block).toBe(true);
  });

  it("the focused screen stays live at any zoom, and one that left the camera runs on for 10 s", () => {
    const focused = planCanvasLod({ ...base, focused: "s5", camera: { x: 0, y: 0, zoom: 0.1 } });
    expect([...focused.live]).toEqual(["s5"]);
    const seen = new Map([["s9", 995]]);
    const kept = planCanvasLod({ ...base, seen, camera: { x: 0, y: 0, zoom: 0.5 } });
    expect(kept.live.has("s9")).toBe(true);
    expect(kept.wakeAt).toBe(995 + 10_000);
    const gone = planCanvasLod({ ...base, seen, now: 12_000, camera: { x: 0, y: 0, zoom: 0.5 } });
    expect(gone.live.has("s9")).toBe(false);
  });

  it("with no size yet every screen with an app runs, as before", () => {
    const lod = planCanvasLod({ ...base, vw: 0, vh: 0, camera: { x: 0, y: 0, zoom: 0.1 } });
    expect(lod.live.size).toBe(12);
    expect(lod.block).toBe(false);
  });
});
