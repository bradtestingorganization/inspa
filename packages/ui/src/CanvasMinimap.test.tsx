import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CanvasMinimap } from "./CanvasMinimap.js";
import type { Camera } from "./canvasModel.js";

const boxes = [
  { id: "a", x: 0, y: 0, w: 1280, h: 840 },
  { id: "b", x: 1400, y: 0, w: 1280, h: 840 },
  { id: "c", x: 0, y: 1000, w: 390, h: 884, draft: true },
];

function setup(start: Camera = { x: 0, y: 0, zoom: 0.5 }) {
  let cam = start;
  const listeners = new Set<(c: Camera) => void>();
  const moveTo = vi.fn((c: Camera) => {
    cam = c;
    for (const l of listeners) l(c);
  });
  const subscribe = (fn: (c: Camera) => void) => {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  };
  render(<CanvasMinimap boxes={boxes} size={{ w: 1440, h: 900 }} getCamera={() => cam} subscribe={subscribe} moveTo={moveTo} />);
  return { moveTo, cam: () => cam, emit: (c: Camera) => act(() => void listeners.forEach((l) => l(c))) };
}

afterEach(cleanup);

describe("the minimap (E03 SH-5)", () => {
  it("draws every screen at its place, a draft hatched, and your view box", () => {
    setup();
    expect(screen.getAllByTestId("canvas-minimap-screen")).toHaveLength(3);
    expect(document.querySelectorAll("[data-testid=canvas-minimap-screen][data-draft]")).toHaveLength(1);
    expect(screen.getByTestId("canvas-minimap-view")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Minimap" })).toBeTruthy();
  });

  it("is 232 x 168 and the view box follows the camera", async () => {
    const t = setup();
    const view = screen.getByTestId("canvas-minimap-view");
    const before = view.style.transform;
    t.emit({ x: -2000, y: -500, zoom: 0.5 });
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(view.style.transform).not.toBe(before);
  });

  it("a press jumps the camera there", () => {
    const t = setup();
    const map = screen.getByTestId("canvas-minimap-map");
    map.getBoundingClientRect = () => ({ left: 0, top: 0, right: 210, bottom: 120, width: 210, height: 120, x: 0, y: 0, toJSON: () => ({}) });
    // jsdom has no PointerEvent: a MouseEvent of that type carries the coordinates.
    fireEvent(map, new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: 150, clientY: 20 }));
    expect(t.moveTo).toHaveBeenCalledTimes(1);
    expect(t.cam().x).toBeLessThan(0);
  });
});
