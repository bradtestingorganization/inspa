// SF-4 (#585): the toast stack rests 72 px up at bottom left and rises above the composer's box when it shares columns.
import { describe, expect, it } from "vitest";
import { TOASTS_BOTTOM, TOASTS_GAP, toastsBottom } from "./toastPlace.js";

describe("SF-4 toast stack placement", () => {
  const stack = { left: 12, right: 426 };

  it("rests at 72 px with no composer shown", () => {
    expect(toastsBottom({ hostBottom: 900, stack, composer: null })).toBe(TOASTS_BOTTOM);
  });

  it("rests at 72 px when the composer is beside it, not under it", () => {
    expect(toastsBottom({ hostBottom: 900, stack, composer: { left: 512, right: 962, top: 840 } })).toBe(72);
    // Edges touching is still beside.
    expect(toastsBottom({ hostBottom: 900, stack, composer: { left: 426, right: 900, top: 600 } })).toBe(72);
  });

  it("rises to 8 px above an expanded composer's box that shares its columns", () => {
    // The box from #1017 at 1024 wide: 88 px tall, 12 px up, starting at 266.
    expect(toastsBottom({ hostBottom: 768, stack, composer: { left: 266, right: 646, top: 668 } })).toBe(768 - 668 + TOASTS_GAP);
  });

  it("never sinks below its resting place, even for a low composer under it", () => {
    expect(toastsBottom({ hostBottom: 900, stack, composer: { left: 100, right: 700, top: 860 } })).toBe(72);
  });

  it("rounds up, so a fractional box never leaves the stack a pixel over it", () => {
    expect(toastsBottom({ hostBottom: 768.4, stack, composer: { left: 266, right: 646, top: 668 } })).toBe(109);
  });
});
