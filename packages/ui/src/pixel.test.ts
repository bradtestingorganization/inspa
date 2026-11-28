// Pixel-art icons (#780): two 16x16 single-colour SVGs, applied with CSS masks over currentColor,
// decorative only, and still under prefers-reduced-motion.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const read = (f: string) => readFileSync(join(here, f), "utf8");
const pixel = read("pixel.css").replace(/\/\*[\s\S]*?\*\//g, "");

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

describe("pixel icons (#780)", () => {
  for (const name of ["empty", "sparkle"]) {
    it(`${name}.svg is a single-colour 16x16 pixel grid`, () => {
      const svg = read(`assets/pixel/${name}.svg`);
      expect(svg).toContain('viewBox="0 0 16 16"');
      expect(svg).toContain('shape-rendering="crispEdges"');
      // One colour only: the mask uses alpha, so the icon takes currentColor.
      const colours = new Set([...svg.matchAll(/fill="(#[0-9a-f]+)"/gi)].map((m) => m[1]!.toLowerCase()));
      expect([...colours]).toEqual(["#000"]);
      // Every coordinate lands on the whole-pixel grid inside 0..16.
      for (const d of svg.matchAll(/ d="([^"]+)"/g)) {
        for (const n of d[1]!.match(/-?\d+(\.\d+)?/g)!) {
          expect(Number.isInteger(Number(n))).toBe(true);
          expect(Math.abs(Number(n))).toBeLessThanOrEqual(16);
        }
      }
      // pixel.css masks with it.
      expect(pixel).toContain(`mask-image: url("./assets/pixel/${name}.svg")`);
    });
  }

  it("styles.css loads pixel.css", () => {
    expect(read("styles.css")).toContain('@import "./pixel.css";');
  });

  it("puts the icons on the empty states and the options control; a running edit is no spinner (Ink v8)", () => {
    expect(pixel).toMatch(/\.ip-empty::before[\s\S]*empty\.svg/);
    expect(pixel).toMatch(/\.ip-promptrow:has\(> \.ip-options\)::before[\s\S]*sparkle\.svg/);
    expect(pixel).not.toMatch(/loader\.svg|ip-pixel-spin|data-state="pending"|data-state="running"/);
  });

  it("is decorative: every icon pseudo-element has empty content and paints currentColor", () => {
    for (const m of pixel.matchAll(/content\s*:\s*([^;]+);/g)) expect(m[1]!.trim()).toBe('""');
    expect(pixel).toMatch(/background-color:\s*currentColor/);
  });

  it("only animates inside prefers-reduced-motion: no-preference, on the motion tokens", () => {
    const animated = mediaBlock(pixel, "(prefers-reduced-motion: no-preference)");
    expect(animated).not.toBe("");
    expect(pixel.replace(animated, "")).not.toMatch(/(^|[;{\s])(animation|transition)\s*:/);
    for (const m of animated.matchAll(/animation\s*:\s*([^;]+);/g)) expect(m[1]).toMatch(/var\(--dur-/);
  });
});
