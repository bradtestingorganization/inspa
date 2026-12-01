// Motion tokens (#139): @inspa/kit/motion is the JS spelling of the --dur-* and --ease-* tokens in
// @inspa/kit/tokens.css (#220), plus the Motion springs (master doc › Polish › POL-Motion "Motion tokens, in @inspa/kit").
// One source of truth, two spellings: this test parses tokens.css and fails when either side drifts.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  agent,
  dur,
  ease,
  flipTo,
  prefersReducedMotion,
  sampleSpring,
  settleMs,
  spring,
  springLinear,
  springs,
  stagger,
} from "../motion.js";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const tokensCss = readFileSync(join(kit, "tokens.css"), "utf8");
// The motion section of tokens.css (section 2, the end of its :root block), without comments.
const section = tokensCss.slice(tokensCss.indexOf("---- 2. Motion"), tokensCss.indexOf("\n}", tokensCss.indexOf("---- 2. Motion")));
const motionCss = section.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[\s\S]*?\*\//, "");

/** Literal (non-var()) --dur-* and --ease-* declarations of the motion section, by name. */
function literals(css: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of css.matchAll(/(--(?:dur|ease)-[\w-]+)\s*:\s*([^;]+);/g)) {
    if (!m[2]!.trim().startsWith("var(")) out.set(m[1]!, m[2]!.trim());
  }
  return out;
}
/** `cubic-bezier(.2, .8, .2, 1)` and `cubic-bezier(0.2, 0.8, 0.2, 1)` are the same curve. */
function bezier(value: string): number[] {
  const m = /^cubic-bezier\(([^)]*)\)$/.exec(value.trim());
  if (!m) throw new Error(`not a cubic-bezier: ${value}`);
  return m[1]!.split(",").map((n) => Number(n.trim()));
}
function ms(value: string): number {
  const m = /^(\d+(?:\.\d+)?)ms$/.exec(value.trim());
  if (!m) throw new Error(`not a ms duration: ${value}`);
  return Number(m[1]);
}

const DUR_CSS: Record<keyof typeof dur, string> = {
  instant: "--dur-instant",
  1: "--dur-1",
  2: "--dur-2",
  3: "--dur-3",
  4: "--dur-4",
  settle: "--dur-settle",
  snap: "--dur-snap",
  glide: "--dur-glide",
  soft: "--dur-soft",
  camera: "--dur-camera",
  fade: "--dur-fade",
};
const EASE_CSS: Record<keyof typeof ease, string> = { out: "--ease-out", inOut: "--ease-in-out", exit: "--ease-exit" };

describe("@inspa/kit/motion (#139)", () => {
  const css = literals(motionCss);

  it("finds the motion tokens in tokens.css", () => {
    expect(css.size).toBeGreaterThan(0);
  });

  it("has every duration of tokens.css, in ms", () => {
    for (const [key, name] of Object.entries(DUR_CSS)) {
      expect(css.has(name), `${name} in tokens.css`).toBe(true);
      expect(dur[key as keyof typeof dur], `dur[${key}] vs ${name}`).toBe(ms(css.get(name)!));
    }
  });

  it("has every easing of tokens.css, as the same curve", () => {
    for (const [key, name] of Object.entries(EASE_CSS)) {
      expect(css.has(name), `${name} in tokens.css`).toBe(true);
      expect(bezier(ease[key as keyof typeof ease]), `ease.${key} vs ${name}`).toEqual(bezier(css.get(name)!));
    }
  });

  it("carries the agent at work: aura 3.2 s, aura-out 320 ms, breathe 1.8 s, wind 2.4 s, and no comet (#570)", () => {
    const decl = (name: string) => new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(motionCss)?.[1]?.trim();
    expect(decl("--agent-aura")).toBe("3.2s");
    expect(decl("--agent-aura-out")).toBe("var(--dur-4)");
    expect(decl("--agent-breathe")).toBe("1.8s");
    expect(decl("--agent-wind")).toBe("2.4s");
    expect(agent).toEqual({ aura: 3200, auraOut: dur[4], breathe: 1800, wind: 2400 });
    expect(Object.isFrozen(agent)).toBe(true);
    expect(tokensCss).not.toMatch(/--[\w-]*comet/);
    // The kit's animations spell the same values (canvas.css: the aura, its landing, the skeleton; shell.css: the mark).
    const canvasCss = readFileSync(join(kit, "canvas.css"), "utf8");
    const shellCss = readFileSync(join(kit, "shell.css"), "utf8");
    const s = (n: number) => `${n / 1000}s`;
    expect(canvasCss).toContain(`k-aura ${s(agent.aura)} var(--ease-in-out) infinite alternate`);
    expect(canvasCss).toContain(`k-aura-out ${agent.auraOut}ms`);
    expect(canvasCss).toContain(`k-breathe ${s(agent.breathe)} var(--ease-in-out) infinite alternate`);
    expect(shellCss).toContain(`v-wind ${s(agent.wind)} var(--ease-in-out) infinite`);
    expect(canvasCss).not.toMatch(/k-comet|k-shimmer/);
  });

  it("leaves no motion token of tokens.css out of the JS export", () => {
    const known = new Set([...Object.values(DUR_CSS), ...Object.values(EASE_CSS)]);
    expect([...css.keys()].filter((name) => !known.has(name))).toEqual([]);
  });

  it("names the master doc's three Motion springs", () => {
    expect(spring).toEqual({
      camera: { stiffness: 260, damping: 32 },
      cursor: { stiffness: 500, damping: 40 },
      pick: { stiffness: 320, damping: 30 },
    });
  });

  it("matches the springs tokens.css names in its comment", () => {
    for (const [name, s] of Object.entries(spring)) {
      expect(section).toContain(`${name} { stiffness: ${s.stiffness}, damping: ${s.damping} }`);
    }
    expect(section).toContain("@inspa/kit/motion");
  });

  it("cannot be changed at run time", () => {
    expect(Object.isFrozen(dur) && Object.isFrozen(ease) && Object.isFrozen(spring)).toBe(true);
    expect(Object.isFrozen(spring.camera)).toBe(true);
  });

  it("has the options stagger of tokens.css (#269): 40 ms, zeroed by reduced motion", () => {
    expect(stagger).toBe(40);
    expect(ms(/--stagger\s*:\s*([^;]+);/.exec(motionCss)![1]!)).toBe(stagger);
    const reduce = tokensCss.slice(tokensCss.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduce.slice(0, reduce.indexOf("}"))).toMatch(/--stagger: 0ms;/);
  });

  describe("sampleSpring and spring.pick (#269, POL-Feel › no bounce or overshoot)", () => {
    it("spring.pick settles on its target without ever passing it, in about POL-Motion's 320 ms", () => {
      const p = sampleSpring(spring.pick);
      expect(p[0]).toBe(0);
      expect(p.at(-1)).toBe(1);
      for (let i = 1; i < p.length; i++) {
        expect(p[i]!, `frame ${i}`).toBeLessThanOrEqual(1);
        expect(p[i]!, `frame ${i} goes back`).toBeGreaterThanOrEqual(p[i - 1]!);
      }
      const ms = ((p.length - 1) * 1000) / 60;
      expect(ms).toBeGreaterThan(200);
      expect(ms).toBeLessThanOrEqual(320);
      // The last step is a short one: no visible snap onto the target.
      expect(1 - p.at(-2)!).toBeLessThan(0.01);
    });

    it("the raw pick spring is just under critical damping at mass 1, so its overshoot is under 1% before the clamp", () => {
      const zeta = spring.pick.damping / (2 * Math.sqrt(spring.pick.stiffness));
      expect(zeta).toBeGreaterThan(0.8);
      expect(Math.exp((-zeta * Math.PI) / Math.sqrt(1 - zeta * zeta))).toBeLessThan(0.01);
    });

    it("never overshoots for critically damped, overdamped or springy springs either", () => {
      for (const s of [
        { stiffness: 100, damping: 20 },
        { stiffness: 100, damping: 60 },
        { stiffness: 500, damping: 5 },
        { stiffness: 320, damping: 30, mass: 2 },
      ]) {
        const p = sampleSpring(s);
        expect(Math.max(...p), JSON.stringify(s)).toBe(1);
        expect(
          p.every((v, i) => i === 0 || v >= p[i - 1]!),
          JSON.stringify(s),
        ).toBe(true);
      }
    });
  });

  describe("flipTo (#269, POL-Motion › Pick an option)", () => {
    type Call = { keyframes: Keyframe[]; options: KeyframeAnimationOptions; cancelled: boolean };
    function fakeEl(to: { left: number; top: number; width: number; height: number }, opts: { reduce?: boolean; offsetWidth?: number } = {}) {
      const calls: Call[] = [];
      const el = {
        ownerDocument: { defaultView: { matchMedia: () => ({ matches: opts.reduce === true }) } },
        offsetWidth: opts.offsetWidth ?? to.width,
        getBoundingClientRect: () => to,
        animate(keyframes: Keyframe[], options: KeyframeAnimationOptions) {
          const call = { keyframes, options, cancelled: false };
          calls.push(call);
          return { cancel: () => void (call.cancelled = true) };
        },
      };
      return { el: el as unknown as Element, calls };
    }
    const parse = (t: unknown) => {
      const m = /^translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\((-?[\d.]+), (-?[\d.]+)\)$/.exec(String(t));
      if (!m) throw new Error(`not a FLIP transform: ${String(t)}`);
      return m.slice(1).map(Number) as [number, number, number, number];
    };

    it("animates only transform, from the old place to the new on the sampled spring, never past it", () => {
      const { el, calls } = fakeEl({ left: 400, top: 100, width: 200, height: 120 });
      expect(flipTo(el, { left: 100, top: 300, width: 200, height: 120 })).not.toBeNull();
      expect(calls).toHaveLength(1);
      const { keyframes, options } = calls[0]!;
      for (const k of keyframes) expect(Object.keys(k)).toEqual(["transform"]);
      expect(options.easing).toBe("linear");
      expect(options.duration).toBeCloseTo(((sampleSpring(spring.pick).length - 1) * 1000) / 60);
      const xs = keyframes.map((k) => parse(k.transform));
      expect(xs[0]).toEqual([-300, 200, 1, 1]);
      expect(xs.at(-1)).toEqual([0, 0, 1, 1]);
      for (let i = 1; i < xs.length; i++) {
        // Moving right and up: x rises to 0 and y falls to 0, never passing it.
        expect(xs[i]![0]).toBeGreaterThanOrEqual(xs[i - 1]![0]);
        expect(xs[i]![0]).toBeLessThanOrEqual(0);
        expect(xs[i]![1]).toBeLessThanOrEqual(xs[i - 1]![1]);
        expect(xs[i]![1]).toBeGreaterThanOrEqual(0);
      }
    });

    it("scales from the old size, and divides the move by the canvas zoom", () => {
      const { el, calls } = fakeEl({ left: 0, top: 0, width: 200, height: 100 }, { offsetWidth: 400 });
      flipTo(el, { left: 100, top: 50, width: 100, height: 50 });
      const first = parse(calls[0]!.keyframes[0]!.transform);
      // The centres differ by (50, 25) screen px at zoom 0.5: (100, 50) in the frame's own px.
      expect(first).toEqual([100, 50, 0.5, 0.5]);
    });

    it("is a no-op under prefers-reduced-motion: reduce, and when nothing moved", () => {
      const reduced = fakeEl({ left: 400, top: 100, width: 200, height: 120 }, { reduce: true });
      expect(flipTo(reduced.el, { left: 100, top: 300, width: 200, height: 120 })).toBeNull();
      expect(reduced.calls).toHaveLength(0);
      const still = fakeEl({ left: 400, top: 100, width: 200, height: 120 });
      expect(flipTo(still.el, { left: 400, top: 100, width: 200, height: 120 })).toBeNull();
      expect(still.calls).toHaveLength(0);
    });

    it("a second flip of the same element interrupts the first", () => {
      const { el, calls } = fakeEl({ left: 400, top: 100, width: 200, height: 120 });
      flipTo(el, { left: 100, top: 300, width: 200, height: 120 });
      flipTo(el, { left: 200, top: 200, width: 200, height: 120 });
      expect(calls.map((c) => c.cancelled)).toEqual([true, false]);
    });
  });

  describe("prefersReducedMotion", () => {
    it("is false without a window or matchMedia", () => {
      expect(prefersReducedMotion()).toBe(false);
      expect(prefersReducedMotion({})).toBe(false);
    });

    it("reads the media query once per window", () => {
      const queries: string[] = [];
      const win = {
        matchMedia: (q: string) => {
          queries.push(q);
          return { matches: true };
        },
      };
      expect(prefersReducedMotion(win)).toBe(true);
      expect(prefersReducedMotion(win)).toBe(true);
      expect(queries).toEqual(["(prefers-reduced-motion: reduce)"]);
      expect(prefersReducedMotion({ matchMedia: () => ({ matches: false }) })).toBe(false);
    });
  });
});

// V3 motion law (master doc › Canvas screens › V3-01 Motion): four springs, the fade, generated linear() curves.
describe("V3 springs and the fade (V3-01)", () => {
  const css = literals(motionCss);
  const reduce = tokensCss.slice(tokensCss.indexOf("@media (prefers-reduced-motion: reduce)"));
  const reduceBlock = reduce.slice(0, reduce.indexOf("}"));
  /** The numbers of a `linear(...)` easing. */
  function linearPoints(value: string): number[] {
    const m = /^linear\(([^)]*)\)$/.exec(value.trim());
    if (!m) throw new Error(`not a linear(): ${value}`);
    return m[1]!.split(",").map((n) => Number(n.trim()));
  }
  function decl(name: string): string {
    const m = new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(motionCss);
    if (!m) throw new Error(`${name} not in tokens.css`);
    return m[1]!.trim();
  }
  const NAMES = ["snap", "glide", "soft", "camera"] as const;

  it("T-MO-01: springs.snap/glide/soft/camera are 520/36, 300/26, 180/20, 260/32 (camera is spring.camera)", () => {
    expect(springs).toEqual({
      snap: { stiffness: 520, damping: 36 },
      glide: { stiffness: 300, damping: 26 },
      soft: { stiffness: 180, damping: 20 },
      camera: { stiffness: 260, damping: 32 },
    });
    expect(springs.camera).toEqual(spring.camera);
    expect(Object.isFrozen(springs) && Object.isFrozen(springs.snap)).toBe(true);
  });

  it("T-MO-01: the generated snap curve is the board's linear() string", () => {
    expect(springLinear(springs.snap)).toBe(
      "linear(0, 0.056, 0.183, 0.337, 0.49, 0.628, 0.743, 0.833, 0.901, 0.948, 0.98, 1, 1.011, 1.016, 1.018, 1.016, 1.014, 1.011, 1.009, 1.006, 1)",
    );
  });

  it("T-MO-01: the linear() generated from each spring equals --spring-* in tokens.css to 3 decimals", () => {
    for (const name of NAMES) {
      const js = linearPoints(springLinear(springs[name]));
      const fromCss = linearPoints(decl(`--spring-${name}`));
      expect(fromCss.length, `--spring-${name} points`).toBe(js.length);
      fromCss.forEach((v, i) => expect(v.toFixed(3), `--spring-${name}[${i}]`).toBe(js[i]!.toFixed(3)));
      expect(js[0]).toBe(0);
      expect(js[js.length - 1]).toBe(1);
    }
  });

  it("T-MO-01: --dur-snap/glide/soft/camera equal each spring's settle time (±10 ms), and dur has them", () => {
    for (const name of NAMES) {
      const token = ms(css.get(`--dur-${name}`)!);
      expect(Math.abs(token - settleMs(springs[name])), `--dur-${name} vs settle`).toBeLessThanOrEqual(10);
      expect(dur[name]).toBe(token);
    }
    expect([dur.snap, dur.glide, dur.soft, dur.camera]).toEqual([320, 450, 580, 360]);
  });

  it("T-MO-01: the fade is 120 ms on --ease-exit", () => {
    expect(ms(css.get("--dur-fade")!)).toBe(120);
    expect(dur.fade).toBe(120);
    expect(decl("--ease-fade")).toBe("var(--ease-exit)");
  });

  it("T-MO-02: reduced motion sets --dur-snap/glide/soft/camera to 0 ms and keeps --dur-fade at 120 ms", () => {
    for (const name of NAMES) expect(reduceBlock, `--dur-${name}`).toMatch(new RegExp(`--dur-${name}: 0ms;`));
    const fade = /--dur-fade\s*:\s*([^;]+);/.exec(reduceBlock);
    if (fade) expect(ms(fade[1]!)).toBe(120);
    expect(ms(css.get("--dur-fade")!)).toBe(120);
  });

  it("T-MO-02: the spring curves need no reduced-motion override (a zero duration is enough)", () => {
    expect(reduceBlock).not.toMatch(/--spring-/);
  });
});

