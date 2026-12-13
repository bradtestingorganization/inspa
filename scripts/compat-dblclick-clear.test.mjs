// openScreen double-clicks a screen where nothing of the editor covers it (#1610: the pages bar over the first screens
// of a saved layout on Inspa's second start in tanstack-start-basic, so the prompt stage never opened the screen).
import { describe, expect, it } from "vitest";
import { dblclickClear } from "./compat/lib/measure.mjs";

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
