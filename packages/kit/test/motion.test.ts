// Motion tokens (#139): @inspa/kit/motion is the JS spelling of the --dur-* and --ease-* tokens in
// @inspa/kit/tokens.css (#220), plus the Motion springs (master doc › Polish › POL-Motion "Motion tokens, in @inspa/kit").
// One source of truth, two spellings: this test parses tokens.css and fails when either side drifts.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { dur, ease, prefersReducedMotion, spring } from "../motion.js";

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
