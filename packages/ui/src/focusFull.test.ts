// Full screen in focus: the sizing math, and the choice kept for the session.
import { afterEach, describe, expect, it, vi } from "vitest";
import { fullBoxIn, fullScreenFit, readFullScreen, sameBox, writeFullScreen } from "./focusFull.js";

const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("fullScreenFit", () => {
  it("puts the screen's top left on the area's, at zoom 1, the frame as big as the area", () => {
    expect(fullScreenFit({ left: 240, top: 84, w: 900, h: 620 }, { x: 1500, y: -300 })).toEqual({ camera: { zoom: 1, x: -1260, y: 384 }, w: 900, h: 620 });
  });

  it("sizes in whole pixels (never past the area) and never below 1", () => {
    expect(fullScreenFit({ left: 10.6, top: 3.2, w: 899.7, h: 0.4 }, { x: 0, y: 0 })).toEqual({ camera: { zoom: 1, x: 11, y: 3 }, w: 899, h: 1 });
  });
});

describe("fullBoxIn", () => {
  it("is the area relative to the canvas's own box", () => {
    expect(fullBoxIn(rect(300, 120, 800, 600), rect(0, 40, 1400, 900))).toEqual({ left: 300, top: 80, w: 800, h: 600 });
  });

  it("is null before the editor is laid out", () => {
    expect(fullBoxIn(null, rect(0, 0, 10, 10))).toBeNull();
    expect(fullBoxIn(rect(0, 0, 0, 0), rect(0, 0, 10, 10))).toBeNull();
    expect(fullBoxIn(rect(0, 0, 10, 10), undefined)).toBeNull();
  });
});

describe("sameBox", () => {
  it("ignores sub-pixel changes and sees whole-pixel ones", () => {
    expect(sameBox({ left: 1, top: 2, w: 300.2, h: 400 }, { left: 1.1, top: 2, w: 300.6, h: 400 })).toBe(true);
    expect(sameBox({ left: 1, top: 2, w: 300, h: 400 }, { left: 1, top: 2, w: 301, h: 400 })).toBe(false);
    expect(sameBox(null, null)).toBe(true);
    expect(sameBox(null, { left: 0, top: 0, w: 1, h: 1 })).toBe(false);
  });
});

describe("the choice for the session", () => {
  it("is off at first, kept once on, and forgotten when off", () => {
    expect(readFullScreen()).toBe(false);
    writeFullScreen(true);
    expect(readFullScreen()).toBe(true);
    writeFullScreen(false);
    expect(readFullScreen()).toBe(false);
  });

  it("is off, and never throws, when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => writeFullScreen(true)).not.toThrow();
    expect(readFullScreen()).toBe(false);
  });
});
