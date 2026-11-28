// Motion tokens and micro-interactions (#744): the tokens exist with their values, reduced motion
// zeroes them, every animation is wrapped in `prefers-reduced-motion: no-preference`, and only
// transform and opacity ever animate (nothing that re-lays out).
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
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

describe("motion tokens (#744, docs/polish.md #21)", () => {
  it("defines the polish durations and easings on :root", () => {
    expect(decl(tokens, "--dur-instant")).toBe("0ms");
    expect(decl(tokens, "--dur-1")).toBe("80ms");
    expect(decl(tokens, "--dur-2")).toBe("140ms");
    expect(decl(tokens, "--dur-3")).toBe("220ms");
    expect(decl(tokens, "--dur-4")).toBe("320ms");
    expect(decl(tokens, "--dur-settle")).toBe("600ms");
    expect(decl(tokens, "--ease-out")).toBe("cubic-bezier(0.2, 0.8, 0.2, 1)");
    expect(decl(tokens, "--ease-in-out")).toBe("cubic-bezier(0.65, 0, 0.35, 1)");
    expect(decl(tokens, "--ease-exit")).toBe("cubic-bezier(0.4, 0, 1, 1)");
  });

  it("keeps the Ink motion names as aliases in the one easing family (no bounce)", () => {
    expect(decl(tokens, "--dur-fast")).toBe("var(--dur-2)");
    expect(decl(tokens, "--dur-base")).toBe("var(--dur-3)");
    for (const ease of ["--ease", "--ease-standard", "--ease-emphasized", "--ease-spring"]) {
      expect(decl(tokens, ease), ease).toBe("var(--ease-out)");
    }
  });

  it("collapses every duration to 0 under prefers-reduced-motion", () => {
    const reduce = mediaBlock(tokens, "(prefers-reduced-motion: reduce)");
    for (const d of ["--dur-1", "--dur-2", "--dur-3", "--dur-4", "--dur-settle"]) expect(decl(reduce, d), d).toBe("0ms");
  });

  // cssFiles() lists only src/*.css; the launcher's stagger sat in src/launcher/ and kept Ink's 80ms --dur-instant
  // after it became 0ms (#21). These walk every stylesheet under src, nested ones included.
  const allCss = (dir = here): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? (e.name === "node_modules" ? [] : allCss(join(dir, e.name))) : e.name.endsWith(".css") ? [join(dir, e.name)] : [],
    );
  const sheets = allCss().map((f) => ({ file: relative(here, f), css: readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "") }));

  it("every motion token a stylesheet reads is defined in tokens.css (none removed or renamed under it)", () => {
    expect(sheets.some((s) => s.file === join("launcher", "launcher.css"))).toBe(true);
    for (const { file, css } of sheets) {
      for (const [, name] of css.matchAll(/var\((--(?:dur|ease)-[\w-]+)/g)) {
        expect(decl(tokens, name!), `${file}: ${name}`).toBeDefined();
      }
    }
  });

  it("never scales --dur-instant: it is 0ms, so a calc() of it is always 0 (Ink's 80ms is --dur-1)", () => {
    for (const { file, css } of sheets) {
      for (const m of css.matchAll(/calc\(([^;{}]*)\)/g)) expect(m[1], `${file}: calc(${m[1]})`).not.toMatch(/--dur-instant/);
      for (const m of css.matchAll(/(animation|transition)(-delay|-duration)?\s*:\s*([^;]+);/g)) {
        expect(m[3], `${file}: ${m[0]}`).not.toMatch(/--dur-instant/);
      }
    }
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
