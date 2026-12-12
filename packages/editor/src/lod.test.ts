// Level of detail (master doc › E03 Canvas, SH-3): the pure policy. Blocks below 15%, snapshot tiles from 15 to 40%,
// live frames from 40% for the frames inside the camera plus one screen of margin, 8 at most and the nearest the
// centre first; a focused screen live with up to 4 linked screens warm; 10 s keep-alive; a skeleton only after 300 ms.
import { describe, expect, it } from "vitest";
import type { Camera } from "./doc.js";
import {
  BLOCK_BELOW,
  cameraRect,
  inReach,
  KEEP_ALIVE_MS,
  LIVE_FROM,
  MAX_LIVE,
  MAX_WARM,
  planDetail,
  showSkeleton,
  showSnapshotSkeleton,
  SKELETON_MS,
  tierChange,
  warmFrames,
  zoomTier,
  type LodFrame,
} from "./lod.js";

const VW = 1440;
const VH = 900;

/** `n` frames of 640 × 400 in rows of `cols`, 160 px apart, all runnable with a snapshot. */
function grid(n: number, cols = 8, extra: Partial<LodFrame> = {}): LodFrame[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `f${i}`,
    x: (i % cols) * 800,
    y: Math.floor(i / cols) * 560,
    w: 640,
    h: 400,
    runnable: true,
    snapshot: true,
    ...extra,
  }));
}

/** The camera at `zoom` with the canvas point (cx, cy) at the window's centre. */
function at(zoom: number, cx: number, cy: number): Camera {
  return { zoom, x: VW / 2 - cx * zoom, y: VH / 2 - cy * zoom };
}

const live = (plan: ReturnType<typeof planDetail>) => [...plan.detail].filter(([, d]) => d === "live").map(([id]) => id);
const count = (plan: ReturnType<typeof planDetail>, d: string) => [...plan.detail.values()].filter((v) => v === d).length;

describe("zoomTier", () => {
  it("is a block below 15%, a snapshot from 15% to under 40%, live from 40%", () => {
    expect(zoomTier(0.149)).toBe("block");
    expect(zoomTier(0.15)).toBe("snapshot");
    expect(zoomTier(0.399)).toBe("snapshot");
    expect(zoomTier(0.4)).toBe("live");
    expect(zoomTier(4)).toBe("live");
    expect(BLOCK_BELOW).toBe(0.15);
    expect(LIVE_FROM).toBe(0.4);
  });
});

describe("planDetail: the tiers", () => {
  const frames = grid(6, 3);
  const centre = at(1, 1100, 500);

  it("at 14.9% every frame is a block, none live", () => {
    const plan = planDetail({ frames, camera: { ...centre, zoom: 0.149 }, vw: VW, vh: VH });
    expect(count(plan, "block")).toBe(6);
    expect(live(plan)).toEqual([]);
  });

  it("at 15% and at 39.9% every frame is its snapshot tile, none live", () => {
    for (const zoom of [0.15, 0.399]) {
      const plan = planDetail({ frames, camera: at(zoom, 1100, 500), vw: VW, vh: VH });
      expect(count(plan, "snapshot")).toBe(6);
      expect(live(plan)).toEqual([]);
    }
  });

  it("a frame with no snapshot yet is a block at the snapshot tier, and a draft keeps its own sheet", () => {
    const fs: LodFrame[] = [
      { id: "a", x: 0, y: 0, w: 640, h: 400, runnable: true, snapshot: false },
      { id: "d", x: 800, y: 0, w: 640, h: 400, runnable: false, snapshot: false, draft: true },
    ];
    const plan = planDetail({ frames: fs, camera: at(0.25, 700, 200), vw: VW, vh: VH });
    expect(plan.detail.get("a")).toBe("block");
    expect(plan.detail.get("d")).toBe("snapshot");
    // Below 15% the draft is a block like any other.
    expect(planDetail({ frames: fs, camera: at(0.1, 700, 200), vw: VW, vh: VH }).detail.get("d")).toBe("block");
  });

  it("at 40% the frames in reach are live; a frame with no app (a draft, no src) never is", () => {
    const fs = [...grid(2, 2), { id: "d", x: 0, y: 560, w: 640, h: 400, runnable: false, snapshot: false, draft: true }];
    const plan = planDetail({ frames: fs, camera: at(0.4, 700, 400), vw: VW, vh: VH });
    expect(live(plan).sort()).toEqual(["f0", "f1"]);
    expect(plan.detail.get("d")).toBe("snapshot");
  });
});

describe("planDetail: the live budget", () => {
  it("never has more than 8 live with 40 frames, at any zoom from 40% and anywhere on the canvas", () => {
    const frames = grid(40, 8);
    for (const zoom of [0.4, 0.5, 0.75, 1, 2]) {
      for (const [cx, cy] of [
        [0, 0],
        [3200, 1400],
        [6000, 2500],
      ]) {
        const plan = planDetail({ frames, camera: at(zoom, cx!, cy!), vw: VW, vh: VH });
        expect(live(plan).length).toBeLessThanOrEqual(MAX_LIVE);
      }
    }
    // At 40% over the middle many more than 8 are in reach: the budget is what holds it to 8.
    const plan = planDetail({ frames, camera: at(0.4, 3200, 1400), vw: VW, vh: VH });
    expect(live(plan)).toHaveLength(8);
    expect(MAX_LIVE).toBe(8);
  });

  it("the frames nearest the window's centre win", () => {
    const frames = grid(40, 8);
    // The centre of f19 (row 2, col 3): (3*800 + 320, 2*560 + 200).
    const plan = planDetail({ frames, camera: at(0.4, 2720, 1320), vw: VW, vh: VH });
    const on = live(plan);
    expect(on).toContain("f19");
    // Its four neighbours are nearer than any corner of the grid.
    for (const id of ["f18", "f20", "f11", "f27"]) expect(on).toContain(id);
    for (const id of ["f0", "f7", "f32", "f39"]) expect(on).not.toContain(id);
    // The wanted list is in that order: nearest first.
    expect(plan.wanted[0]).toBe("f19");
  });

  it("with the budget spent, the frames left out show their snapshot", () => {
    const plan = planDetail({ frames: grid(40, 8), camera: at(0.4, 3200, 1400), vw: VW, vh: VH });
    expect(count(plan, "snapshot")).toBe(32);
  });
});

describe("planDetail: one screen of margin", () => {
  // At 100% the camera shows canvas x 0..1440, y 0..900.
  const camera: Camera = { x: 0, y: 0, zoom: 1 };
  const frame = (x: number, y: number): LodFrame => ({ id: "m", x, y, w: 640, h: 400, runnable: true, snapshot: true });

  it("a frame just outside the camera, less than its own width away, is live (preloaded)", () => {
    expect(planDetail({ frames: [frame(1440 + 600, 0)], camera, vw: VW, vh: VH }).detail.get("m")).toBe("live");
    expect(planDetail({ frames: [frame(-640 - 600, 0)], camera, vw: VW, vh: VH }).detail.get("m")).toBe("live");
    expect(planDetail({ frames: [frame(0, 900 + 390)], camera, vw: VW, vh: VH }).detail.get("m")).toBe("live");
  });

  it("a frame more than its own width (or height) beyond the camera is not", () => {
    expect(planDetail({ frames: [frame(1440 + 660, 0)], camera, vw: VW, vh: VH }).detail.get("m")).toBe("snapshot");
    expect(planDetail({ frames: [frame(-640 - 660, 0)], camera, vw: VW, vh: VH }).detail.get("m")).toBe("snapshot");
    expect(planDetail({ frames: [frame(0, 900 + 410)], camera, vw: VW, vh: VH }).detail.get("m")).toBe("snapshot");
    expect(planDetail({ frames: [frame(0, -400 - 410)], camera, vw: VW, vh: VH }).detail.get("m")).toBe("snapshot");
  });

  it("inReach and cameraRect agree with the camera's shape", () => {
    const rect = cameraRect({ x: -200, y: -100, zoom: 0.5 }, VW, VH);
    expect(rect).toEqual({ x0: 400, y0: 200, x1: 400 + VW / 0.5, y1: 200 + VH / 0.5 });
    expect(inReach({ x: 400 - 1280 + 1, y: 200, w: 640, h: 400 }, rect)).toBe(true);
    expect(inReach({ x: 400 - 1280 - 1, y: 200, w: 640, h: 400 }, rect)).toBe(false);
  });
});

describe("planDetail: focus (F)", () => {
  const frames = grid(10, 10);
  const arrows = [
    { from: "f0", to: "f1" },
    { from: "f0", to: "f2" },
    { from: "f0", to: "f3" },
    { from: "f0", to: "f4" },
    { from: "f0", to: "f5" },
    { from: "f9", to: "f0" },
  ];

  it("the focused screen is live with up to 4 linked screens warm, the ones it goes to first", () => {
    expect(warmFrames("f0", arrows, () => true)).toEqual(["f1", "f2", "f3", "f4"]);
    expect(MAX_WARM).toBe(4);
    // Zoomed out on a far corner, nothing else would be live: only the focus and its warm links are.
    const plan = planDetail({ frames, arrows, camera: at(0.25, -20000, -20000), vw: VW, vh: VH, focused: "f0" });
    expect(live(plan).sort()).toEqual(["f0", "f1", "f2", "f3", "f4"]);
    expect(plan.wanted.slice(0, 5)).toEqual(["f0", "f1", "f2", "f3", "f4"]);
  });

  it("the screens that come to it count when it goes to fewer than 4; a draft is never warm", () => {
    const fs = [...grid(3, 3), { id: "d", x: 0, y: 900, w: 640, h: 400, runnable: false, snapshot: false, draft: true }];
    const links = [
      { from: "f0", to: "d" },
      { from: "f0", to: "f1" },
      { from: "f2", to: "f0" },
    ];
    expect(warmFrames("f0", links, (id) => id !== "d")).toEqual(["f1", "f2"]);
    const plan = planDetail({ frames: fs, arrows: links, camera: at(0.1, 0, 0), vw: VW, vh: VH, focused: "f0" });
    expect(live(plan).sort()).toEqual(["f0", "f1", "f2"]);
    expect(plan.detail.get("d")).toBe("block");
  });

  it("focus plus the frames in reach still never go over 8", () => {
    const many = grid(40, 8);
    const plan = planDetail({ frames: many, arrows: [{ from: "f0", to: "f39" }], camera: at(0.5, 3200, 1400), vw: VW, vh: VH, focused: "f0" });
    const on = live(plan);
    expect(on).toHaveLength(8);
    expect(on).toContain("f0");
    expect(on).toContain("f39");
  });
});

describe("planDetail: 10 s keep-alive", () => {
  const frames = grid(16, 8);
  const here = at(0.5, 700, 200);
  // Far from every frame: nothing else claims the budget.
  const away = at(0.5, 30000, 30000);

  it("a live frame that leaves the camera keeps running 10 s, then drops back to its snapshot", () => {
    const first = planDetail({ frames, camera: here, vw: VW, vh: VH, now: 0 });
    expect(first.detail.get("f0")).toBe("live");
    const seen = new Map(first.wanted.map((id) => [id, 0]));

    const moved = planDetail({ frames, camera: away, vw: VW, vh: VH, seen, now: 1000 });
    expect(moved.detail.get("f0")).toBe("live");
    expect(moved.kept).toContain("f0");
    expect(moved.wakeAt).toBe(KEEP_ALIVE_MS);

    const late = planDetail({ frames, camera: away, vw: VW, vh: VH, seen, now: KEEP_ALIVE_MS - 1 });
    expect(late.detail.get("f0")).toBe("live");
    const gone = planDetail({ frames, camera: away, vw: VW, vh: VH, seen, now: KEEP_ALIVE_MS });
    expect(gone.detail.get("f0")).toBe("snapshot");
    expect(gone.wakeAt).toBeNull();
  });

  it("kept frames only use what the frames in the camera leave of the budget, and never take it over 8", () => {
    const many = grid(40, 8);
    const seen = new Map(Array.from({ length: 8 }, (_, i) => [`f${i}`, 500 + i]));
    const plan = planDetail({ frames: many, camera: at(0.4, 3200, 1600), vw: VW, vh: VH, seen, now: 1000 });
    expect(live(plan)).toHaveLength(8);
    // Eight frames in reach of the new place fill the budget, so none of the old row is kept.
    expect(plan.kept).toEqual([]);
  });

  it("the most recently seen kept frames win what is left", () => {
    const fs = grid(4, 4);
    const seen = new Map([
      ["f0", 100],
      ["f1", 300],
      ["f2", 200],
    ]);
    // Nothing in reach, so all three could be kept: they are, newest first.
    const plan = planDetail({ frames: fs, camera: at(0.5, 30000, 30000), vw: VW, vh: VH, seen, now: 1000 });
    expect(plan.kept).toEqual(["f1", "f2", "f0"]);
    expect(plan.wakeAt).toBe(100 + KEEP_ALIVE_MS);
  });

  it("nothing is kept below 40%: zooming out drops every live frame to its snapshot at once", () => {
    const seen = new Map([["f0", 900]]);
    const plan = planDetail({ frames, camera: at(0.3, 700, 200), vw: VW, vh: VH, seen, now: 1000 });
    expect(plan.detail.get("f0")).toBe("snapshot");
    expect(plan.kept).toEqual([]);
  });
});

describe("showSkeleton", () => {
  it("only after 300 ms, only while the app has not loaded, and never over a snapshot", () => {
    expect(SKELETON_MS).toBe(300);
    expect(showSkeleton(299, false, false)).toBe(false);
    expect(showSkeleton(300, false, false)).toBe(true);
    expect(showSkeleton(5000, true, false)).toBe(false);
    expect(showSkeleton(5000, false, true)).toBe(false);
  });
});

// #1419 (E03 SH-3, SH-6): a tile still on its way is never a bare white box.
describe("showSnapshotSkeleton", () => {
  it("only after 300 ms while the tile is pending, kept while it crossfades in, never once it is in", () => {
    expect(showSnapshotSkeleton(0, true, false)).toBe(false);
    expect(showSnapshotSkeleton(299, true, false)).toBe(false);
    expect(showSnapshotSkeleton(300, true, false)).toBe(true);
    expect(showSnapshotSkeleton(0, false, true)).toBe(true);
    expect(showSnapshotSkeleton(5000, false, false)).toBe(false);
  });
});

// V3-02 T-CV-04: the tier edges stay; a tier change is an in-place 120 ms crossfade (MO-CV-6).
describe("tier changes (V3-02 T-CV-04)", () => {
  it("keeps the tier edges: blocks under 15%, snapshots to 40%, 8 live", () => {
    expect(BLOCK_BELOW).toBe(0.15);
    expect(LIVE_FROM).toBe(0.4);
    expect(MAX_LIVE).toBe(8);
  });
  it("a change of tier is a 120 ms crossfade from the old to the new; no change is null", () => {
    expect(tierChange("block", "snapshot")).toEqual({ from: "block", to: "snapshot", crossfadeMs: 120 });
    expect(tierChange("snapshot", "live")).toEqual({ from: "snapshot", to: "live", crossfadeMs: 120 });
    expect(tierChange("live", "block")).toEqual({ from: "live", to: "block", crossfadeMs: 120 });
    expect(tierChange("live", "live")).toBeNull();
  });
  it("the skeleton shows only when the paint takes longer than 300 ms", () => {
    expect(SKELETON_MS).toBe(300);
    expect(showSkeleton(299, false, false)).toBe(false);
    expect(showSkeleton(300, false, false)).toBe(true);
    expect(showSkeleton(1000, true, false)).toBe(false);
  });
});
