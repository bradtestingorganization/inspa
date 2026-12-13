// The compat harness flies to a screen before measuring on it unless its live app frame is on the viewport (#1764).
import { describe, expect, it } from "vitest";
import { dblclickClear, needsFlight, shareOnViewport } from "./compat/lib/measure.mjs";

const viewport = { width: 1440, height: 900 };

describe("openScreen's 'is it on screen' decision (#1764)", () => {
  it("flies when the app frame is not live, below live zoom, or has no box", () => {
    const box = { x: 200, y: 150, width: 1028, height: 642.5 };
    expect(needsFlight({ attached: false, zoom: 80, box, viewport })).toBe(true);
    expect(needsFlight({ attached: true, zoom: 39, box, viewport })).toBe(true);
    expect(needsFlight({ attached: true, zoom: 80, box: null, viewport })).toBe(true);
  });

  it("flies to a live screen wholly off the viewport (tailwind-nextjs-blog, run 48929435742)", () => {
    const box = { x: -1076.5, y: 167.75, width: 1028, height: 642.5 };
    expect(shareOnViewport(box, viewport)).toBe(0);
    expect(needsFlight({ attached: true, zoom: 80, box, viewport })).toBe(true);
  });

  it("flies when less than half of the frame is on the viewport, not when more is", () => {
    const mostlyOff = { x: 1440 - 300, y: 100, width: 1028, height: 642.5 };
    const mostlyOn = { x: 1440 - 800, y: 100, width: 1028, height: 642.5 };
    expect(needsFlight({ attached: true, zoom: 80, box: mostlyOff, viewport })).toBe(true);
    expect(needsFlight({ attached: true, zoom: 80, box: mostlyOn, viewport })).toBe(false);
  });

  it("stays when the live frame is on the viewport, or fills it when zoomed in", () => {
    expect(needsFlight({ attached: true, zoom: 80, box: { x: 206, y: 129, width: 1028, height: 642.5 }, viewport })).toBe(false);
    const big = { x: -400, y: -300, width: 2570, height: 1606 };
    expect(shareOnViewport(big, viewport)).toBe(1);
    expect(needsFlight({ attached: true, zoom: 200, box: big, viewport })).toBe(false);
  });

  it("does not judge the box without a viewport, and an unread zoom is not below live zoom", () => {
    const off = { x: -1076.5, y: 167.75, width: 1028, height: 642.5 };
    expect(needsFlight({ attached: true, zoom: 80, box: off, viewport: null })).toBe(false);
    expect(needsFlight({ attached: true, zoom: null, box: { x: 206, y: 129, width: 1028, height: 642.5 }, viewport })).toBe(false);
  });
});

// openScreen double-clicks a screen where nothing of the editor covers it (#1610: the pages bar over the first screens
// of a saved layout on Inspa's second start in tanstack-start-basic, so the prompt stage never opened the screen).

// Stand-ins for the editor page and a frame body: `clear` answers "a point of the frame nothing covers", one per look.
const setup = (clear) => {
  const calls = { dblclick: [], wheel: [] };
  const body = {
    waitFor: async () => {},
    evaluate: async () => (clear.length ? clear.shift() : null),
    dblclick: async (opts) => calls.dblclick.push(opts),
  };
  const page = {
    viewportSize: () => ({ width: 1440, height: 900 }),
    mouse: { move: async () => {}, wheel: async (dx, dy) => calls.wheel.push([dx, dy]) },
  };
  return { page, body, calls };
};

describe("dblclickClear (#1610)", () => {
  it("double-clicks the clear point it found, without moving the camera", async () => {
    const { page, body, calls } = setup([{ x: 29, y: 30 }]);
    await dblclickClear(page, body);
    expect(calls.wheel).toEqual([]);
    expect(calls.dblclick).toHaveLength(1);
    expect(calls.dblclick[0].position).toEqual({ x: 29, y: 30 });
  });

  it("pans the canvas down while a popover covers the whole frame, then double-clicks it", async () => {
    const { page, body, calls } = setup([null, null, { x: 10, y: 5 }]);
    await dblclickClear(page, body);
    expect(calls.wheel).toEqual([
      [0, -225],
      [0, -225],
    ]);
    expect(calls.dblclick.map((c) => c.position)).toEqual([{ x: 10, y: 5 }]);
  });

  it("after three pans it double-clicks anyway, so Playwright's error says what covers the frame", async () => {
    const { page, body, calls } = setup([]);
    await dblclickClear(page, body);
    expect(calls.wheel).toHaveLength(3);
    expect(calls.dblclick).toHaveLength(1);
    expect(calls.dblclick[0].position).toBeUndefined();
  });
});
