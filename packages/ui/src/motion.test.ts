// Motion tokens and micro-interactions (#744): the tokens exist with their values, reduced motion
// zeroes them, every animation is wrapped in `prefers-reduced-motion: no-preference`, and only
// transform and opacity ever animate (nothing that re-lays out).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cssFiles } from "./test/css.js";

const here = dirname(fileURLToPath(import.meta.url));
const read = (f: string) => readFileSync(join(here, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const tokens = read("tokens.css");
const motion = read("motion.css");
const styles = read("styles.css");

/** The body of the first `@media <query> { ... }` block, matched by brace depth. */
function mediaBlock(css: string, query: string): string {
  const start = css.indexOf(`@media ${query}`);
  if (start < 0) return "";
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  return "";
}

const decl = (css: string, name: string) => css.match(new RegExp(`${name}\\s*:\\s*([^;]+);`))?.[1]?.trim();

describe("motion tokens (#744)", () => {
  it("defines the durations and easings on :root", () => {
    expect(decl(tokens, "--dur-instant")).toBe("80ms");
    expect(decl(tokens, "--dur-fast")).toBe("140ms");
    expect(decl(tokens, "--dur-base")).toBe("220ms");
    for (const ease of ["--ease-standard", "--ease-emphasized", "--ease-spring"]) {
      expect(decl(tokens, ease)).toMatch(/^cubic-bezier\(/);
    }
    // The spring overshoots: its first control point's y is above 1.
    const spring = decl(tokens, "--ease-spring")!.match(/cubic-bezier\(([^)]+)\)/)![1]!.split(",").map(Number);
    expect(spring[1]).toBeGreaterThan(1);
  });

  it("collapses every duration to 0 under prefers-reduced-motion", () => {
    const reduce = mediaBlock(tokens, "(prefers-reduced-motion: reduce)");
    for (const d of ["--dur-instant", "--dur-fast", "--dur-base"]) expect(decl(reduce, d)).toBe("0ms");
  });

  it("styles.css loads motion.css", () => {
    expect(styles).toContain('@import "./motion.css";');
  });
});

describe("micro-interactions (#744)", () => {
  const animated = mediaBlock(motion, "(prefers-reduced-motion: no-preference)");

  it("only animates inside prefers-reduced-motion: no-preference", () => {
    expect(animated).not.toBe("");
    const outside = motion.replace(animated, "");
    expect(outside).not.toMatch(/(^|[;{\s])(animation|transition)\s*:/);
  });

  it("covers panels, popovers, dialogs, toasts and the Hand off success shimmer", () => {
    for (const sel of [".ip-compare-backdrop", ".ip-compare", ".ip-palette", ".ip-audit", ".ip-flows-panel", ".ip-mention", ".ip-status[data-state=\"done\"]", ".ip-board-status"]) {
      expect(animated).toContain(sel);
    }
    expect(animated).toMatch(/\.ip-sheet-result:has\(\[data-testid="pr-url"\]\)::after[\s\S]*animation:\s*ip-shimmer/);
    expect(tokens).toMatch(/--ip-shimmer:\s*linear-gradient/);
  });

  it("uses the motion tokens, not literal times", () => {
    for (const m of animated.matchAll(/animation\s*:\s*([^;]+);/g)) {
      expect(m[1]).toMatch(/var\(--dur-/);
      expect(m[1]).toMatch(/var\(--ease-/);
      expect(m[1]).not.toMatch(/\d(ms|s)\b/);
    }
    // Every packages/ui/src/*.css, found rather than listed.
    for (const css of cssFiles().map(read)) {
      for (const m of css.matchAll(/transition\s*:\s*([^;]+);/g)) expect(m[1]).not.toMatch(/\d(ms|s)\b/);
    }
  });

  it("keyframes move only transform and opacity", () => {
    const frames = [...motion.matchAll(/@keyframes\s+[\w-]+\s*\{([\s\S]*?\})\s*\}/g)].map((m) => m[1]!);
    expect(frames.length).toBeGreaterThanOrEqual(5);
    for (const body of frames) {
      for (const [, prop] of body.matchAll(/([a-z-]+)\s*:/g)) expect(["transform", "opacity"]).toContain(prop);
    }
  });
});
