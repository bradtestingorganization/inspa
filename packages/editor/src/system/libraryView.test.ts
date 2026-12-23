import { describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import { livePagesCamera } from "./libraryView.js";

const page = (id: string, x: number, y: number) => ({ id, x, y, w: 1280, h: 800, src: "http://localhost/" }) as Frame;

describe("the pages beside an open color", () => {
  it("shows the page nearest the middle whole, right of the left panel, at the size where pages are live", () => {
    const frames = [page("a", 0, 0), page("b", 1400, 0), page("c", 2800, 0)];
    // At 15% all three sit in the free canvas; b is in its middle.
    const cam = livePagesCamera({ x: 420, y: 300, zoom: 0.15 }, frames, 420, 1108, 900);
    expect(cam.zoom).toBe(0.4);
    expect(1400 * cam.zoom + cam.x).toBe(420);
    expect((1400 + 1280) * cam.zoom + cam.x).toBeLessThan(1108);
    expect(cam.y).toBe(132);
  });
});
