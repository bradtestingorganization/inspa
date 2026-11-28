// Neutral canvas (#216; master doc › Designer panel actions › P1-7). With <html data-canvas="neutral"> the ground
// behind the frames is a grey (R = G = B) of the same OKLCH lightness as the theme's warm --canvas, in light, in OS
// dark and in the pinned themes; without it the warm grounds are untouched. Parses tokens.css itself (vitest stubs CSS
// imports); the cascade in a real browser is on the PR's screenshots.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const raw = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "tokens.css"), "utf8");
const css = raw.replace(/\/\*[\s\S]*?\*\//g, "");

/** The body of the first `{...}` block at or after `from`, with nested braces balanced. */
function blockAfter(src: string, from: number): string {
  if (from < 0) throw new Error("selector not found in tokens.css");
  const open = src.indexOf("{", from);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open + 1, i);
  }
  throw new Error("unbalanced braces in tokens.css");
}

function declarations(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1]!, m[2]!.trim());
  return out;
}

const escape = (s: string) => s.replace(/[[\]().*+?^$|\\]/g, "\\$&");
/** --canvas in the top-level rule whose selector is exactly `selector`. */
function canvasIn(src: string, selector: string): string | undefined {
  const at = src.search(new RegExp(`(^|\\n)\\s*${escape(selector)}\\s*\\{`));
  return at < 0 ? undefined : declarations(blockAfter(src, at)).get("--canvas");
}

/** Every `@media (prefers-color-scheme: dark) { ... }` body in tokens.css. */
function darkMedias(src: string): string[] {
  const out: string[] = [];
  const q = "@media (prefers-color-scheme: dark)";
  for (let at = src.indexOf(q); at >= 0; at = src.indexOf(q, at + q.length)) out.push(blockAfter(src, at));
  return out;
}

function rgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not a 6-digit hex: ${hex}`);
  return [0, 2, 4].map((i) => parseInt(m[1]!.slice(i, i + 2), 16)) as [number, number, number];
}

/** OKLCH lightness of an sRGB hex (Björn Ottosson's OKLab). */
function oklchL(hex: string): number {
  const [r, g, b] = rgb(hex).map((c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
}

const WARM_LIGHT = "#e9e7e0";
const WARM_DARK = "#141311";

const warmLight = canvasIn(css, ":root");
const warmDark = darkMedias(css).map((body) => canvasIn(body, ":root")).find(Boolean);
const neutralLight = canvasIn(css, ':root[data-canvas="neutral"]');
const neutralOsDark = darkMedias(css).map((body) => canvasIn(body, ':root[data-canvas="neutral"]:not([data-theme="light"])')).find(Boolean);
const neutralPinnedDark = canvasIn(css, ':root[data-canvas="neutral"][data-theme="dark"]');
const neutralPinnedLight = canvasIn(css, ':root[data-canvas="neutral"][data-theme="light"]');

function expectNeutralOf(neutral: string | undefined, warm: string): void {
  expect(neutral, "neutral --canvas is declared").toMatch(/^#[0-9a-f]{6}$/i);
  const [r, g, b] = rgb(neutral!);
  expect(r, "chroma 0: R = G").toBe(g);
  expect(g, "chroma 0: G = B").toBe(b);
  expect(Math.abs(oklchL(neutral!) - oklchL(warm))).toBeLessThanOrEqual(0.01);
}

describe("neutral canvas tokens (#216)", () => {
  it("leaves the warm canvas alone without the attribute: #e9e7e0 light, #141311 dark", () => {
    expect(warmLight).toBe(WARM_LIGHT);
    expect(warmDark).toBe(WARM_DARK);
  });

  it("light: a grey with the warm canvas's OKLCH lightness", () => {
    expectNeutralOf(neutralLight, WARM_LIGHT);
    expectNeutralOf(neutralPinnedLight, WARM_LIGHT);
    expect(neutralPinnedLight).toBe(neutralLight);
  });

  it("dark (OS dark and data-theme=dark): a grey with the dark canvas's OKLCH lightness", () => {
    expectNeutralOf(neutralOsDark, WARM_DARK);
    expectNeutralOf(neutralPinnedDark, WARM_DARK);
    expect(neutralPinnedDark).toBe(neutralOsDark);
  });

  it("re-points --canvas only, so --ip-canvas follows and paper, panels and --white stay", () => {
    expect(declarations(blockAfter(css, css.search(/^:root\s*\{/m))).get("--ip-canvas")).toBe("var(--canvas)");
    const neutralRules = [...css.matchAll(/:root\[data-canvas="neutral"\][^{]*\{([^}]*)\}/g)];
    expect(neutralRules.length).toBe(4);
    for (const [, body] of neutralRules) expect([...declarations(body!).keys()]).toEqual(["--canvas"]);
  });

  it("stays out of the blocks theme-force.mjs copies, so theme-force.css needs no change", () => {
    const firstDark = css.indexOf("@media (prefers-color-scheme: dark)");
    expect(css.indexOf("data-canvas")).toBeGreaterThan(firstDark);
    expect(blockAfter(css, firstDark)).not.toContain("data-canvas");
  });
});
