// The new editor's canvas (#312, part 2): the doc store is a mirror the host feeds, and the geometry the canvas draws
// with (fit, zoom about a point, where a flow arrow runs) works without a DOM.
import { describe, expect, it, vi } from "vitest";
import {
  ARROW_GAP,
  arrowBetween,
  arrowEnds,
  chromeScale,
  createDocStore,
  DOC_EMPTY,
  fitCamera,
  frameBounds,
  HEADER_ROOM,
  MAX_ZOOM,
  MIN_ZOOM,
  zoomAt,
} from "./doc.js";
import { createViewStore } from "./view.js";

const box = (x: number, y: number, w = 100, h = 80) => ({ x, y, w, h });

describe("doc store", () => {
  it("starts empty and not loaded", () => {
    const { mirror: _m, ...data } = createDocStore().getState();
    expect(data).toEqual(DOC_EMPTY);
  });

  it("a mirror with the same frames does not notify", () => {
    const frame = { id: "s1", name: "Invoices", route: "/invoices", x: 0, y: 0, w: 1280, h: 800, src: null };
    const store = createDocStore();
    store.getState().mirror({ frames: [frame], loaded: true });
    const listener = vi.fn();
    const off = store.subscribe(listener);
    store.getState().mirror({ frames: [{ ...frame }], loaded: true });
    expect(listener).not.toHaveBeenCalled();
    store.getState().mirror({ arrows: [{ from: "s1", to: "s2" }] });
    expect(listener).toHaveBeenCalledTimes(1);
    off();
  });
});

describe("camera", () => {
  it("zooms about the pointer: the canvas point under it stays put", () => {
    const cam = { x: 100, y: 50, zoom: 0.5 };
    const next = zoomAt(cam, 2, 300, 200);
    expect(next.zoom).toBe(1);
    // canvas point under (300, 200) before: ((300 - 100) / 0.5, (200 - 50) / 0.5) = (400, 300)
    expect(400 * next.zoom + next.x).toBeCloseTo(300);
    expect(300 * next.zoom + next.y).toBeCloseTo(200);
  });

  it("keeps the zoom between its limits", () => {
    expect(zoomAt({ x: 0, y: 0, zoom: 1 }, 100, 0, 0).zoom).toBe(MAX_ZOOM);
    expect(zoomAt({ x: 0, y: 0, zoom: 1 }, 0.0001, 0, 0).zoom).toBe(MIN_ZOOM);
  });

  it("the bounds leave room for the headers above the frames", () => {
    expect(frameBounds([])).toBeNull();
    expect(frameBounds([box(0, 0), box(200, 100)])).toEqual({ x: 0, y: -HEADER_ROOM, w: 300, h: 180 + HEADER_ROOM });
  });

  it("fit centres every frame in the window, inside the islands' insets, and never past 100%", () => {
    const frames = [box(0, 0, 1280, 800), box(1400, 0, 1280, 800)];
    const insets = { top: 72, right: 48, bottom: 88, left: 48 };
    const cam = fitCamera(frames, 1440, 900, insets);
    const b = frameBounds(frames)!;
    const left = b.x * cam.zoom + cam.x;
    const right = (b.x + b.w) * cam.zoom + cam.x;
    const top = b.y * cam.zoom + cam.y;
    const bottom = (b.y + b.h) * cam.zoom + cam.y;
    expect(left).toBeGreaterThanOrEqual(insets.left - 0.001);
    expect(right).toBeLessThanOrEqual(1440 - insets.right + 0.001);
    expect(top).toBeGreaterThanOrEqual(insets.top - 0.001);
    expect(bottom).toBeLessThanOrEqual(900 - insets.bottom + 0.001);
    // Centred on the axis that has room to spare.
    expect(left - insets.left).toBeCloseTo(1440 - insets.right - right);
    expect(fitCamera([box(0, 0, 100, 80)], 1440, 900).zoom).toBe(1);
  });

  it("headers keep their size on screen down to 25%, then shrink with the canvas", () => {
    expect(chromeScale(1)).toBe(1);
    expect(chromeScale(0.5)).toBe(2);
    expect(chromeScale(0.1)).toBe(4);
  });

  it("the view store marks the camera placed once it is set", () => {
    const view = createViewStore({ reducedMotion: false });
    expect(view.getState().placed).toBe(false);
    view.getState().setCamera({ x: 1, y: 2, zoom: 0.5 }, "user");
    expect(view.getState()).toMatchObject({ placed: true, camera: { x: 1, y: 2, zoom: 0.5 } });
    view.getState().select("s1");
    expect(view.getState().selected).toBe("s1");
  });
});

describe("flow arrows", () => {
  it("side by side: from the right side of one to the left side of the next, at the height they share", () => {
    const a = arrowBetween(box(0, 0, 100, 80), box(200, 20, 100, 80))!;
    expect(a.x).toBe(106);
    expect(a.y).toBe(50); // the overlap is 20..80
    expect(a.length).toBe(88);
    expect(a.angle).toBe(0);
  });

  it("back to the left: from the left side, pointing left", () => {
    const a = arrowBetween(box(200, 0), box(0, 0))!;
    expect(a.x).toBe(194);
    expect(a.angle).toBeCloseTo(Math.PI);
  });

  it("one above the other: from the bottom of the upper one down to above the lower one's header", () => {
    const a = arrowBetween(box(0, 0, 100, 80), box(0, 200, 100, 80))!;
    expect(a.x).toBe(50);
    expect(a.y).toBe(86);
    expect(a.length).toBe(200 - HEADER_ROOM - 6 - 86);
    expect(a.angle).toBeCloseTo(Math.PI / 2);
    // At 100% the header is HEADER_ROOM tall: the arrow ends where it was laid out.
    expect(arrowEnds(a, 1).y1).toBeCloseTo(200 - HEADER_ROOM - ARROW_GAP);
  });

  it("one above the other, zoomed out: the arrowhead stays above the lower frame's header as the header grows", () => {
    const a = arrowBetween(box(0, 0, 100, 80), box(0, 400, 100, 80))!;
    expect(a.trimStart).toBe(0);
    expect(a.trimEnd).toBeCloseTo(HEADER_ROOM);
    for (const zoom of [1, 0.5, 0.32, 0.27, 0.25, 0.1]) {
      const c = chromeScale(zoom);
      const e = arrowEnds(a, c);
      expect(e.y0).toBeCloseTo(80 + ARROW_GAP);
      expect(e.y1).toBeCloseTo(400 - HEADER_ROOM * c - ARROW_GAP);
      expect(e.x1).toBeCloseTo(50);
    }
  });

  it("back up, zoomed out: the arrow starts above the lower frame's header", () => {
    const a = arrowBetween(box(0, 400, 100, 80), box(0, 0, 100, 80))!;
    expect(a.trimStart).toBeCloseTo(HEADER_ROOM);
    expect(a.trimEnd).toBe(0);
    const c = chromeScale(0.27);
    const e = arrowEnds(a, c);
    expect(e.y0).toBeCloseTo(400 - HEADER_ROOM * c - ARROW_GAP);
    expect(e.y1).toBeCloseTo(80 + ARROW_GAP);
  });

  it("on a slant, the end still moves up by the header's growth", () => {
    const a = arrowBetween(box(0, 0, 100, 80), box(150, 400, 100, 80))!;
    const c = chromeScale(0.25);
    expect(arrowEnds(a, c).y1).toBeCloseTo(400 - HEADER_ROOM * c - ARROW_GAP);
  });

  it("side by side, nothing moves with the zoom", () => {
    const a = arrowBetween(box(0, 0, 100, 80), box(200, 20, 100, 80))!;
    expect([a.trimStart, a.trimEnd]).toEqual([0, 0]);
  });

  it("no arrow between frames that touch or overlap", () => {
    expect(arrowBetween(box(0, 0, 100, 80), box(104, 0, 100, 80))).toBeNull();
    expect(arrowBetween(box(0, 0, 100, 80), box(50, 0, 100, 80))).toBeNull();
  });

  it("diagonal frames: centre to centre", () => {
    const a = arrowBetween(box(0, 0, 100, 80), box(300, 200, 100, 80))!;
    expect(a.x).toBe(106);
    expect(a.y).toBe(40);
    expect(a.angle).toBeGreaterThan(0);
    expect(a.angle).toBeLessThan(Math.PI / 2);
  });
});
