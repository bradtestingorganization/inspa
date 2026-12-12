// V3-08 MO-CM-11 (#1310): option frames go beside the original, never over another screen or its header (audit #1299
// saw "Option A" printed over the Settings screen beside Invoices).
import { describe, expect, it } from "vitest";
import { optionSlots } from "./hostRuns.js";

const box = (x: number, y = 0, w = 1280, h = 800) => ({ x, y, w, h });
const overlaps = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y - 48 < b.y + b.h && b.y - 48 < a.y + a.h;

describe("optionSlots", () => {
  it("an empty canvas: the options sit in a row right beside the original, 80 apart", () => {
    expect(optionSlots(box(0), [box(0)], 3)).toEqual([1360, 2720, 4080]);
  });

  it("screens beside the original: the options skip past them, in order, covering none", () => {
    const inv = box(0);
    const others = [inv, box(1360), box(2720)];
    const xs = optionSlots(inv, others, 3);
    expect(xs).toEqual([4080, 5440, 6800]);
    for (const x of xs) for (const f of others) expect(overlaps(box(x), f)).toBe(false);
  });

  it("a gap wide enough between screens is used; a screen in another row never moves them", () => {
    const inv = box(0);
    const others = [inv, box(4080), box(1360, 1100)];
    expect(optionSlots(inv, others, 3)).toEqual([1360, 2720, 5440]);
  });

  it("a frame whose header would touch the option's box counts as covered", () => {
    const inv = box(0);
    // Its header sits 48 px above it, just under the original's bottom edge.
    expect(optionSlots(inv, [inv, box(1360, 830)], 1)).toEqual([2720]);
  });
});
