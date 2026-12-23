import { describe, expect, it } from "vitest";
import type { MotionInfo } from "./commands.js";
import {
  clearPatch,
  feelOf,
  hasMotion,
  hoverChoices,
  labelOf,
  FEELS,
  lookPatch,
  parseMs,
  smoothOf,
  smoothPatch,
  smoothTiming,
  timingPatch,
} from "./motionModel.js";

const still = { preset: "none" as const, duration: 0, easing: "ease", delay: 0, writable: true };
const info = (over: Partial<MotionInfo> = {}): MotionInfo => ({
  enter: still,
  exit: { ...still, supported: true },
  hover: { preset: "none", others: false },
  transition: [],
  states: {},
  source: "a.css:1",
  system: "css",
  writable: true,
  ...over,
});
const t = { property: "all", durationMs: 200, easing: "ease-out", delayMs: 0 };

describe("the Motion section's choices", () => {
  it("a new entrance gets a timing of its own; another look keeps the one that is there", () => {
    expect(lookPatch("enter", still, "slide-up")).toEqual({ enter: { preset: "slide-up", duration: 400, easing: "ease-out" } });
    expect(lookPatch("exit", still, "fade")).toEqual({ exit: { preset: "fade", duration: 200, easing: "ease-in" } });
    const now = { ...still, preset: "fade" as const, duration: 900, easing: "linear", delay: 50 };
    expect(lookPatch("enter", now, "pop")).toEqual({ enter: { preset: "pop", duration: 900, easing: "linear", delay: 50 } });
    expect(lookPatch("enter", now, "none")).toEqual({ enter: null });
    expect(timingPatch("enter", now, { delay: 0 })).toEqual({ enter: { duration: 900, easing: "linear", delay: 0 } });
  });

  it("names what the code has in plain words", () => {
    expect(labelOf(FEELS, feelOf("cubic-bezier(.34, 1.56, .64, 1)"))).toBe("Bouncy");
    expect(labelOf(FEELS, feelOf("cubic-bezier(0.4, 0, 0.2, 1)"))).toBe("Natural");
    expect(labelOf(FEELS, feelOf("steps(4)"))).toBe("Its own");
    expect(smoothOf([{ ...t, property: "colors" }])).toBe("colors");
    expect(
      smoothOf([
        { ...t, property: "color" },
        { ...t, property: "transform" },
      ]),
    ).toBe("custom");
    expect(hoverChoices(info({ hover: { preset: "none", others: true } }))[0]!.label).toBe("Color only");
  });

  it("what changes smoothly keeps one timing", () => {
    expect(smoothPatch(info(), "colors").transition!.map((x) => x.property)).toEqual(["background-color", "color", "border-color"]);
    expect(smoothPatch(info({ system: "tailwind", transition: [{ ...t, durationMs: 90 }] }), "colors").transition).toEqual([
      { ...t, property: "colors", durationMs: 90 },
    ]);
    expect(smoothTiming([t, { ...t, property: "color" }], { durationMs: 50 }).transition!.map((x) => x.durationMs)).toEqual([50, 50]);
  });

  it("removing takes away only what is there and can go", () => {
    expect(hasMotion(info())).toBe(false);
    expect(clearPatch(info({ enter: { ...still, preset: "fade", writable: false }, transition: [t] }))).toEqual({ transition: [] });
  });

  it("reads times as typed", () => {
    expect([parseMs("200"), parseMs("0.2s"), parseMs("fast"), parseMs("99999")]).toEqual([200, 200, null, null]);
  });
});
