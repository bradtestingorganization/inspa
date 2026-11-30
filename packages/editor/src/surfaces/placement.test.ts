import { describe, expect, it } from "vitest";
import { anchorGone, placePopover, POP_GAP } from "./placement.js";

const view = { width: 1280, height: 800 };
const size = { width: 288, height: 200 };

describe("SF-2 popover placement", () => {
  it("sits 8 px below its opener, on the opener's left edge", () => {
    const at = placePopover({ left: 100, top: 12, width: 120, height: 32 }, size, view);
    expect(POP_GAP).toBe(8);
    expect(at).toEqual({ left: 100, top: 12 + 32 + 8, above: false, origin: "top left" });
  });

  it("lines up with the opener's right edge on the right side (Share)", () => {
    const at = placePopover({ left: 1100, top: 12, width: 80, height: 32 }, size, view, "r");
    expect(at.left).toBe(1100 + 80 - 288);
    expect(at.origin).toBe("top right");
  });

  it("stays 8 px inside the window", () => {
    expect(placePopover({ left: 2, top: 12, width: 30, height: 32 }, size, view, "r").left).toBe(8);
    expect(placePopover({ left: 1250, top: 12, width: 30, height: 32 }, size, view).left).toBe(1280 - 8 - 288);
  });

  it("opens above an opener near the bottom when there is no room below", () => {
    const at = placePopover({ left: 400, top: 740, width: 60, height: 32 }, size, view);
    expect(at.above).toBe(true);
    expect(at.top).toBe(740 - 8 - 200);
    expect(at.origin).toBe("bottom left");
  });

  it("counts an opener as gone when it scrolled out of the window or is not drawn", () => {
    expect(anchorGone({ left: 10, top: 10, width: 40, height: 20 }, view)).toBe(false);
    expect(anchorGone({ left: 10, top: -30, width: 40, height: 20 }, view)).toBe(true);
    expect(anchorGone({ left: 10, top: 900, width: 40, height: 20 }, view)).toBe(true);
    expect(anchorGone({ left: 0, top: 0, width: 0, height: 0 }, view)).toBe(true);
    expect(anchorGone(null, view)).toBe(true);
  });
});
