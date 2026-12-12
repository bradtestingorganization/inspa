import { describe, expect, it } from "vitest";
import { breaksRule, createCameraTrace, moveJump, PAN_ONLY } from "./cameraRequest.js";
import { createViewStore } from "./view.js";

describe("camera requests (CS-1)", () => {
  it("every camera write is traced with its request kind", () => {
    const view = createViewStore();
    view.getState().setCamera({ x: 10, y: 0, zoom: 1 }, "open");
    view.getState().setCamera({ x: 40, y: 0, zoom: 1 }, "panel");
    view.getState().setCamera({ x: 40, y: 0, zoom: 2 }, "fit");
    expect(
      view
        .getState()
        .cameraTrace()
        .map((m) => m.kind),
    ).toEqual(["open", "panel", "fit"]);
    const last = view.getState().cameraTrace().at(-1)!;
    expect(last.from).toEqual({ x: 40, y: 0, zoom: 1 });
    expect(last.to).toEqual({ x: 40, y: 0, zoom: 2 });
  });

  it("a write that changes nothing is not a move", () => {
    const view = createViewStore();
    view.getState().setCamera({ x: 5, y: 5, zoom: 1 }, "open");
    view.getState().setCamera({ x: 5, y: 5, zoom: 1 }, "panel");
    expect(view.getState().cameraTrace()).toHaveLength(1);
  });

  it("the trace keeps the latest moves only", () => {
    const t = createCameraTrace(3);
    for (let i = 0; i < 5; i++) t.push({ t: i, kind: "user", from: { x: i, y: 0, zoom: 1 }, to: { x: i + 1, y: 0, zoom: 1 } });
    expect(t.moves().map((m) => m.t)).toEqual([2, 3, 4]);
    t.clear();
    expect(t.moves()).toHaveLength(0);
  });

  it("panel and chrome may pan but never zoom", () => {
    expect([...PAN_ONLY].sort()).toEqual(["chrome", "panel"]);
    const pan = { t: 0, from: { x: 0, y: 0, zoom: 1 }, to: { x: 30, y: 0, zoom: 1 } };
    const zoom = { t: 0, from: { x: 0, y: 0, zoom: 1 }, to: { x: 0, y: 0, zoom: 1.5 } };
    expect(breaksRule({ ...pan, kind: "panel" })).toBe(false);
    expect(breaksRule({ ...zoom, kind: "panel" })).toBe(true);
    expect(breaksRule({ ...zoom, kind: "chrome" })).toBe(true);
    expect(breaksRule({ ...zoom, kind: "fit" })).toBe(false);
  });

  it("measures a move's jump at the window's centre in screen px", () => {
    expect(moveJump({ t: 0, kind: "user", from: { x: 0, y: 0, zoom: 1 }, to: { x: 30, y: 40, zoom: 1 } }, 800, 600)).toBeCloseTo(50);
    // Zooming about the centre moves nothing there.
    const from = { x: 0, y: 0, zoom: 1 };
    const to = { x: 400 - 400 * 2, y: 300 - 300 * 2, zoom: 2 };
    expect(moveJump({ t: 0, kind: "fit", from, to }, 800, 600)).toBeCloseTo(0);
  });
});
