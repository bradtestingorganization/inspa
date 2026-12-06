// T-SF-02 (master doc › V3-11 Surfaces, SF-4): toast stack centered on the composer, 8 px above the topmost of
// composer box, composer card, and run stack; never overlaps any of them across 200 random layouts.
import { describe, expect, it } from "vitest";
import { TOASTS_BOTTOM, TOASTS_GAP, TOASTS_MARGIN, toastsPlace, type Box } from "./toastPlace.js";

describe("T-SF-02: V3-11 SF-4 toast stack placement", () => {
  const host = { width: 1440, height: 900, bottom: 900 };
  const stackSize = { width: 320, height: 40 };

  it("centers on the composer and sits 8 px above it when there is no run stack", () => {
    const composer: Box = { left: 460, right: 980, top: 844 };
    const p = toastsPlace({ host, stackSize, composer, card: null, runStack: null });
    expect(Math.abs(p.centerX - 720)).toBeLessThanOrEqual(1);
    expect(p.bottom).toBe(Math.ceil(900 - 844 + TOASTS_GAP));
  });

  it("rises above whichever of composer card and run stack reaches highest", () => {
    const composer: Box = { left: 460, right: 980, top: 844 };
    const card: Box = { left: 460, right: 980, top: 710 };
    const runStack: Box = { left: 460, right: 980, top: 612 };
    const p = toastsPlace({ host, stackSize, composer, card, runStack });
    expect(p.bottom).toBe(Math.ceil(900 - 612 + TOASTS_GAP));
    expect(900 - p.bottom).toBeLessThanOrEqual(runStack.top - TOASTS_GAP);
  });

  it("never overlaps composer, card, or run stack across 200 random layouts", () => {
    let seed = 42;
    const rnd = (lo: number, hi: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return lo + (seed / 0x100000000) * (hi - lo);
    };
    for (let i = 0; i < 200; i++) {
      const w = rnd(320, 640);
      const left = rnd(40, host.width - w - 40);
      const composer: Box = { left, right: left + w, top: rnd(780, 860) };
      const card: Box | null = i % 2 === 0 ? { left, right: left + w, top: rnd(620, composer.top - 20) } : null;
      const runStack: Box | null = i % 3 === 0 ? { left, right: left + w, top: rnd(480, (card ?? composer).top - 20) } : null;
      const p = toastsPlace({ host, stackSize, composer, card, runStack });
      const toastTop = host.bottom - p.bottom - stackSize.height;
      const toastBottom = host.bottom - p.bottom;
      const highest = Math.min(composer.top, card?.top ?? Infinity, runStack?.top ?? Infinity);
      expect(toastBottom).toBeLessThanOrEqual(highest - TOASTS_GAP);
      expect(p.centerX - stackSize.width / 2).toBeGreaterThanOrEqual(TOASTS_MARGIN - 0.5);
      expect(p.centerX + stackSize.width / 2).toBeLessThanOrEqual(host.width - TOASTS_MARGIN + 0.5);
      expect(toastTop).toBeLessThan(toastBottom);
    }
  });

  it("keeps resting TOASTS_BOTTOM export when no composer is present", () => {
    const p = toastsPlace({ host, stackSize, composer: null, card: null, runStack: null });
    expect(p.bottom).toBe(TOASTS_BOTTOM);
  });
});
