// The compat harness flies to a screen before measuring on it unless its live app frame is on the viewport (#1764).
import { describe, expect, it } from "vitest";
import { needsFlight, shareOnViewport } from "./compat/lib/measure.mjs";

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
