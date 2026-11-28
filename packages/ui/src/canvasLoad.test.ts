import { describe, expect, it } from "vitest";
import { canvasUseful, FAST_FRAME_MS, inView, loadConcurrency, MAX_LOADING_CAP, MIN_LOADING, nextFrames, SLOW_FRAME_MS } from "./canvasLoad.js";
import type { Screen } from "./canvasModel.js";

const screenAt = (id: string, x: number, y = 0): Screen => ({ id, route: "/", viewport: "desktop", x, y, w: 1000, h: 600 });
// A row of 6 screens, 1200 apart; the view (1600 × 900 at zoom 0.5) shows the first three.
const row = Array.from({ length: 6 }, (_, i) => screenAt(`s${i + 1}`, i * 1200));
const cam = { x: 0, y: 0, zoom: 0.5 };

describe("loadConcurrency", () => {
  it("is half the machine's cores, within MIN_LOADING and MAX_LOADING_CAP", () => {
    expect(loadConcurrency(8)).toBe(4);
    expect(loadConcurrency(12)).toBe(6);
    expect(loadConcurrency(2)).toBe(MIN_LOADING);
    expect(loadConcurrency(64)).toBe(MAX_LOADING_CAP);
    // Unknown (an old browser, a test): as a 4-core machine.
    expect(loadConcurrency(undefined)).toBe(2);
    expect(loadConcurrency(Number.NaN)).toBe(2);
  });

  it("slows down when the last frames loaded slowly, speeds up when they loaded fast, once three have", () => {
    expect(loadConcurrency(8, [SLOW_FRAME_MS + 1, SLOW_FRAME_MS + 1])).toBe(4);
    expect(loadConcurrency(8, [SLOW_FRAME_MS + 1, SLOW_FRAME_MS + 500, 9000])).toBe(3);
    expect(loadConcurrency(8, [FAST_FRAME_MS - 1, 200, 300])).toBe(6);
    expect(loadConcurrency(8, [1500, 1500, 1500])).toBe(4);
    // Only the last six count: an old slow start does not hold back a machine that has caught up.
    expect(loadConcurrency(8, [9000, 9000, 9000, 100, 100, 100, 100, 100, 100])).toBe(6);
    expect(loadConcurrency(2, [9000, 9000, 9000])).toBe(MIN_LOADING);
  });
});

describe("inView", () => {
  it("tells a screen in the view (partly counts) from one outside it", () => {
    expect(inView(row[0]!, cam, 1600, 900)).toBe(true);
    expect(inView(row[2]!, cam, 1600, 900)).toBe(true); // starts at 1200 px, ends at 1700: partly in
    expect(inView(row[3]!, cam, 1600, 900)).toBe(false);
    expect(inView(row[3]!, cam, 1600, 900, 300)).toBe(true);
    expect(inView(screenAt("up", 0, -2000), cam, 1600, 900)).toBe(false);
  });
});

describe("nextFrames", () => {
  it("starts screens in view first, nearest the middle of the view, then the rest nearest first", () => {
    // The middle of the view is at canvas (1600, 900): s2 is nearest.
    expect(nextFrames(row, new Set(), 0, cam, 1600, 900, { max: 6 })).toEqual(["s2", "s1", "s3", "s4", "s5", "s6"]);
    // An out-of-view screen nearer the middle than an in-view one still waits for the in-view ones.
    const odd = [screenAt("far-in", 2000, 0), screenAt("near-out", 1000, 1000)];
    const c = { x: 0, y: 0, zoom: 0.5 };
    expect(nextFrames(odd, new Set(), 0, c, 1600, 400, { max: 2 })).toEqual(["far-in", "near-out"]);
  });

  it("starts only as many as are free beside the frames loading, and none twice", () => {
    expect(nextFrames(row, new Set(), 4, cam, 1600, 900, { max: 6 })).toEqual(["s2", "s1"]);
    expect(nextFrames(row, new Set(["s2", "s1"]), 1, cam, 1600, 900, { max: 3 })).toEqual(["s3", "s4"]);
    expect(nextFrames(row, new Set(), 3, cam, 1600, 900, { max: 3 })).toEqual([]);
  });

  it("while the camera moves, starts screens in view only", () => {
    expect(nextFrames(row, new Set(), 0, cam, 1600, 900, { max: 6, moving: true })).toEqual(["s2", "s1", "s3"]);
    expect(nextFrames(row, new Set(["s1", "s2", "s3"]), 0, cam, 1600, 900, { max: 6, moving: true })).toEqual([]);
  });

  it("a canvas not measured yet has no view: nearest first", () => {
    expect(nextFrames(row, new Set(), 0, cam, 0, 0, { max: 2, moving: true })).toEqual(["s1", "s2"]);
  });
});

describe("canvasUseful", () => {
  it("is true once every screen shows its live frame or its kept screenshot", () => {
    const live = new Set(["a"]);
    const shot = new Set(["b"]);
    expect(canvasUseful(["a", "b"], (id) => live.has(id), (id) => shot.has(id))).toBe(true);
    expect(canvasUseful(["a", "b", "c"], (id) => live.has(id), (id) => shot.has(id))).toBe(false);
    expect(canvasUseful([], () => false, () => false)).toBe(true);
  });
});

describe("blocksDone (the loading card's Progress row)", () => {
  it("fills a block only when its screens have loaded, one block per screen up to MAX_BLOCKS", async () => {
    const { blocksDone, MAX_BLOCKS } = await import("./CanvasLoading.js");
    expect(blocksDone(0, 8)).toBe(0);
    expect(blocksDone(5, 8)).toBe(5);
    expect(blocksDone(9, 8)).toBe(8);
    // 40 screens on 16 blocks: a block is 2.5 screens, never rounded up.
    expect(blocksDone(2, 40)).toBe(0);
    expect(blocksDone(3, 40)).toBe(1);
    expect(blocksDone(40, 40)).toBe(MAX_BLOCKS);
    expect(blocksDone(0, 0)).toBe(0);
  });
});
