import { describe, expect, it } from "vitest";
import { anchorGone, placePopover, POP_GAP, POP_MARGIN } from "./placement.js";

const view = { width: 1280, height: 800 };
const size = { width: 288, height: 200 };

describe("T-SF-01: V3-11 SF-3 popover placement and arrow", () => {
  it("sits 8 px below its opener, 12 px inside window, with top arrow pointing at anchor center", () => {
    const anchor = { left: 100, top: 12, width: 120, height: 32 };
    const at = placePopover(anchor, size, view);
    expect(POP_GAP).toBe(8);
    expect(POP_MARGIN).toBe(12);
    expect(at.left).toBe(100);
    expect(at.top).toBe(12 + 32 + 8);
    expect(at.above).toBe(false);
    expect(at.sideways).toBeUndefined();
    expect(at.origin).toBe("top left");
    expect(at.arrow.edge).toBe("top");
    expect(Math.abs(at.left + at.arrow.offset - (anchor.left + anchor.width / 2))).toBeLessThanOrEqual(2);
  });

  it("lines up with the opener's right edge on the right side (Share)", () => {
    const anchor = { left: 1100, top: 12, width: 80, height: 32 };
    const at = placePopover(anchor, size, view, "r");
    expect(at.left).toBe(1100 + 80 - 288);
    expect(at.origin).toBe("top right");
    expect(Math.abs(at.left + at.arrow.offset - (anchor.left + anchor.width / 2))).toBeLessThanOrEqual(2);
  });

  it("stays 12 px inside the window horizontally", () => {
    expect(placePopover({ left: 2, top: 12, width: 30, height: 32 }, size, view, "r").left).toBe(12);
    expect(placePopover({ left: 1250, top: 12, width: 30, height: 32 }, size, view).left).toBe(1280 - 12 - 288);
  });

  it("opens above an opener near the bottom when there is no room below, pointing bottom arrow at center", () => {
    const anchor = { left: 400, top: 740, width: 60, height: 32 };
    const at = placePopover(anchor, size, view);
    expect(at.above).toBe(true);
    expect(at.top).toBe(740 - 8 - 200);
    expect(at.origin).toBe("bottom left");
    expect(at.arrow.edge).toBe("bottom");
    expect(Math.abs(at.left + at.arrow.offset - (anchor.left + anchor.width / 2))).toBeLessThanOrEqual(2);
  });

  it("flips sideways when neither below nor above fits vertically", () => {
    const shortView = { width: 1280, height: 320 };
    const anchor = { left: 160, top: 130, width: 60, height: 40 };
    const at = placePopover(anchor, size, shortView);
    expect(at.sideways).toBe("right");
    expect(at.left).toBe(160 + 60 + 8);
    expect(at.arrow.edge).toBe("left");
    expect(Math.abs(at.top + at.arrow.offset - (anchor.top + anchor.height / 2))).toBeLessThanOrEqual(2);
  });

  it("counts an opener as gone when it scrolled out of the window or is not drawn", () => {
    expect(anchorGone({ left: 10, top: 10, width: 40, height: 20 }, view)).toBe(false);
    expect(anchorGone({ left: 10, top: -30, width: 40, height: 20 }, view)).toBe(true);
    expect(anchorGone({ left: 10, top: 900, width: 40, height: 20 }, view)).toBe(true);
    expect(anchorGone({ left: 0, top: 0, width: 0, height: 0 }, view)).toBe(true);
    expect(anchorGone(null, view)).toBe(true);
  });
});
