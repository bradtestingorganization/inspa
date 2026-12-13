import { describe, expect, it } from "vitest";
import type { MotionInfo } from "./commands.js";
import {
  ANIM_PRESETS,
  animFolded,
  animPatch,
  animReadOnlyReason,
  bezierOf,
  exitBlockedReason,
  curvePath,
  DEFAULT_TRANSITION,
  EASING_PRESETS,
  easingLabel,
  motionSummary,
  parseMs,
  reducedNote,
  springSamples,
  stateClasses,
  statePatch,
  stateValue,
  transitionPatch,
  transitionProperties,
} from "./motionModel.js";

const info = (over: Partial<MotionInfo> = {}): MotionInfo => ({
  transition: [],
  states: {},
  source: "src/layout/Sidebar.css:58",
  system: "css",
  writable: true,
  ...over,
});

describe("Motion section model (MO-1)", () => {
  it("adds POL-Motion's 140 ms ease-out on everything when there is no transition", () => {
    expect(transitionPatch([], {})).toEqual({
      transition: [DEFAULT_TRANSITION],
    });
    expect(DEFAULT_TRANSITION).toEqual({
      property: "all",
      durationMs: 140,
      easing: "ease-out",
      delayMs: 0,
    });
  });

  it("changes the first transition and keeps the rest as the source has them", () => {
    const cur = [
      {
        property: "background-color",
        durationMs: 200,
        easing: "ease-out",
        delayMs: 0,
      },
      { property: "opacity", durationMs: 80, easing: "linear", delayMs: 0 },
    ];
    expect(transitionPatch(cur, { durationMs: 120 })).toEqual({
      transition: [{ ...cur[0], durationMs: 120 }, cur[1]],
    });
  });

  it("sets one declaration in one state, and removes it with an empty value", () => {
    expect(statePatch("active", "scale", " 0.97 ")).toEqual({
      states: { active: [{ prop: "scale", value: "0.97" }] },
    });
    expect(statePatch("hover", "background-color", "")).toEqual({
      states: { hover: [{ prop: "background-color", value: "" }] },
    });
  });

  it("reads a state's value, and a Tailwind state's classes", () => {
    const css = info({
      states: {
        hover: [{ prop: "background-color", value: "var(--color-accent)" }],
      },
    });
    expect(stateValue(css, "hover", "background-color")).toBe("var(--color-accent)");
    expect(stateValue(css, "active", "scale")).toBe("");
    const tw = info({
      system: "tailwind",
      states: { hover: [{ prop: "class", value: "hover:bg-blue-600" }] },
    });
    expect(stateClasses(tw, "hover")).toEqual(["hover:bg-blue-600"]);
  });

  it("names presets, and shows an unknown easing as written", () => {
    expect(easingLabel("ease-out")).toBe("Ease out");
    expect(easingLabel("cubic-bezier(.2, .8, .2, 1)")).toBe("Snappy");
    expect(easingLabel("spring.pick")).toBe("Spring");
    expect(easingLabel("linear(0, 0.5 20%, 1)")).toBe("Spring");
    expect(easingLabel("var(--ease-out)")).toBe("var(--ease-out)");
    expect(new Set(EASING_PRESETS.map((p) => p.id)).size).toBe(EASING_PRESETS.length);
  });

  it("draws the curve: beziers from their points, springs from a simulation, anything else straight", () => {
    expect(bezierOf("ease-out")).toEqual([0, 0, 0.58, 1]);
    expect(bezierOf("cubic-bezier(0.4, 0, 1, 1)")).toEqual([0.4, 0, 1, 1]);
    expect(bezierOf("var(--ease)")).toBeNull();
    expect(curvePath("linear", 100, 50)).toBe("M0 50.0 C0.0 50.0 100.0 0.0 100.0 0.0");
    const s = springSamples("spring.pick")!;
    expect(s[0]).toBe(0);
    expect(s.at(-1)!).toBeCloseTo(1, 2);
    expect(curvePath("spring.pick").startsWith("M0.0 64.0 L")).toBe(true);
    expect(curvePath("var(--x)", 100, 50)).toBe("M0 50.0 L100.0 0.0");
  });

  it("reads typed times", () => {
    expect(parseMs("200")).toBe(200);
    expect(parseMs("200ms")).toBe(200);
    expect(parseMs("0.2s")).toBe(200);
    expect(parseMs("fast")).toBeNull();
    expect(parseMs("90000")).toBeNull();
  });

  it("summarises the folded section", () => {
    expect(motionSummary(null)).toBe("No motion");
    expect(motionSummary(info())).toBe("No motion");
    expect(
      motionSummary(
        info({
          transition: [
            {
              property: "all",
              durationMs: 200,
              easing: "ease-out",
              delayMs: 0,
            },
          ],
        }),
      ),
    ).toBe("200 ms · Ease out");
  });

  it("offers Tailwind's groups only in a Tailwind project", () => {
    expect(transitionProperties("tailwind")).toContain("colors");
    expect(transitionProperties("css")).not.toContain("colors");
  });

  it("says when a state moves, for people who reduce motion; colour alone keeps quiet", () => {
    expect(
      reducedNote(
        info({
          states: { hover: [{ prop: "background-color", value: "red" }] },
        }),
      ),
    ).toBeNull();
    expect(reducedNote(info({ states: { active: [{ prop: "scale", value: "0.97" }] } }))).toMatch(/fade/);
  });
});

describe("MO-3 enter and exit (#1754)", () => {
  const base: MotionInfo = { transition: [], states: {}, source: "Dialog.css:4", system: "css", writable: true };
  const rise = { preset: "rise" as const, from: { opacity: 0, transform: "translateY(8px)" }, duration: 300, easing: "ease-in-out", delay: 20, writable: true };

  it("lists None, Fade, Rise, Scale, Custom in order", () => {
    expect(ANIM_PRESETS.map((p) => p.label)).toEqual(["None", "Fade", "Rise", "Scale", "Custom"]);
  });

  it("folds when there is no animation or it is None", () => {
    expect(animFolded(undefined)).toBe(true);
    expect(animFolded({ ...rise, preset: "none" })).toBe(true);
    expect(animFolded(rise)).toBe(false);
  });

  it("a preset pick on a new enter takes POL-Motion's 220 ms ease-out", () => {
    expect(animPatch("enter", undefined, { preset: "rise" })).toEqual({ enter: { preset: "rise", duration: 220, easing: "ease-out", delay: 0 } });
    expect(animPatch("exit", undefined, { preset: "fade" })?.exit?.easing).toBe("cubic-bezier(0.4, 0, 1, 1)");
  });

  it("a timing edit keeps the preset and the other timings", () => {
    expect(animPatch("enter", rise, { duration: 220 })).toEqual({ enter: { preset: "rise", duration: 220, easing: "ease-in-out", delay: 20 } });
    expect(animPatch("enter", { ...rise, preset: "custom" }, { easing: "ease-out" })).toEqual({
      enter: { from: rise.from, duration: 300, easing: "ease-out", delay: 20 },
    });
  });

  it("None writes nothing", () => {
    expect(animPatch("enter", rise, { preset: "none" })).toBeNull();
  });

  it("an exit on an unmounting element is blocked with its reason", () => {
    expect(exitBlockedReason({ ...rise, preset: "none", supported: false })).toBe("This element is removed by React; exit needs a CSS-hidden state");
    expect(exitBlockedReason({ ...rise, supported: false, reason: "Unmounted" })).toBe("Unmounted");
    expect(exitBlockedReason({ ...rise, supported: true })).toBeNull();
    expect(exitBlockedReason(undefined)).toBeNull();
  });

  it("Framer Motion and GSAP rows are read-only with the section's reason", () => {
    expect(animReadOnlyReason({ ...base, writable: false, system: "library", why: "Framer Motion animates this" }, rise)).toBe("Framer Motion animates this");
    expect(animReadOnlyReason(base, { ...rise, writable: false, reason: "Inline style" })).toBe("Inline style");
    expect(animReadOnlyReason(base, rise)).toBeNull();
  });
});
