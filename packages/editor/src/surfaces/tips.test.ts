// T-SF-04 (master doc › Canvas screens › V3-11 Surfaces, SF-5): the first tooltip after a 300 ms rest; within 600 ms
// of one hiding the next shows at once (and the same element glides, Tooltips.tsx); keyboard focus shows it at once.
import { describe, expect, it } from "vitest";
import { TIP_DELAY, TIP_WARM, tipDelay } from "./tips.js";

describe("T-SF-04: tooltip timing (V3-11 SF-5)", () => {
  it("the first tooltip waits 300 ms", () => {
    expect(TIP_DELAY).toBe(300);
    expect(tipDelay(10_000, null)).toBe(300);
  });

  it("within 600 ms of one hiding, the next shows at once; after that it waits again", () => {
    expect(TIP_WARM).toBe(600);
    expect(tipDelay(10_000, 10_000 - 50)).toBe(0);
    expect(tipDelay(10_000, 10_000 - 600)).toBe(0);
    expect(tipDelay(10_000, 10_000 - 601)).toBe(300);
  });

  it("keyboard focus shows it at once, warm or not", () => {
    expect(tipDelay(10_000, null, true)).toBe(0);
    expect(tipDelay(10_000, 10_000 - 5000, true)).toBe(0);
  });
});
