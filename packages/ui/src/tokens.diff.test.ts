// Diff viewer colours (#781): every syntax colour stays at least 4.5:1 (WCAG AA) on the grounds a diff
// is drawn on (--ip-bg, the --ip-bg-raised scroll panel) and on the added/removed row tints laid over them,
// in light and dark. Parses the CSS itself: vitest stubs CSS imports (even ?raw) to an empty string.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(join(here, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const css = read("tokens.css");
const diffCss = read("diffviewer.css");

function blockAfter(src: string, from: number): string {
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
  for (const m of body.matchAll(/(--ip-[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1]!, m[2]!.trim());
  return out;
}

const light = declarations(blockAfter(css, css.search(/^:root\s*\{/m)));
const darkMedia = blockAfter(css, css.indexOf("@media (prefers-color-scheme: dark)"));
const dark = new Map([...light, ...declarations(blockAfter(darkMedia, darkMedia.indexOf(":root")))]);

type Rgba = [number, number, number, number];

function parse(colour: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(colour);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1]!.slice(i, i + 2), 16)).concat(1) as Rgba;
  const fn = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+))?\s*\)$/i.exec(colour);
  if (fn) return [Number(fn[1]), Number(fn[2]), Number(fn[3]), fn[4] === undefined ? 1 : Number(fn[4])];
  throw new Error(`unsupported colour ${colour}`);
}

/** `top` composited over the opaque `under`. */
function over(top: Rgba, under: Rgba): Rgba {
  const a = top[3];
  return [0, 1, 2].map((i) => top[i]! * a + under[i]! * (1 - a)).concat(1) as Rgba;
}

function luminance([r, g, b]: Rgba): number {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const SYNTAX = ["string", "keyword", "number", "tag", "attr"] as const;

describe("diff viewer colours (#781)", () => {
  for (const [name, vars] of [["light", light], ["dark", dark]] as const) {
    const token = (n: string) => {
      let v = vars.get(n);
      // Semantic tokens may alias a scale step (#897: --ip-bg: var(--ip-gray-1)); follow the chain.
      for (let ref; v && (ref = /^var\(\s*(--ip-[\w-]+)\s*\)$/.exec(v)); ) v = vars.get(ref[1]!);
      if (!v) throw new Error(`${n} is not defined in ${name}`);
      return parse(v);
    };
    const grounds = { "--ip-bg": token("--ip-bg"), "--ip-bg-raised": token("--ip-bg-raised") };
    const backgrounds: Array<[string, Rgba]> = [];
    for (const [g, rgb] of Object.entries(grounds)) {
      backgrounds.push([g, rgb]);
      backgrounds.push([`--ip-diff-add-bg on ${g}`, over(token("--ip-diff-add-bg"), rgb)]);
      backgrounds.push([`--ip-diff-del-bg on ${g}`, over(token("--ip-diff-del-bg"), rgb)]);
    }

    for (const s of SYNTAX) {
      it(`${name}: --ip-syntax-${s} is at least 4.5:1 on the page, the panel and both row tints`, () => {
        const fg = token(`--ip-syntax-${s}`);
        expect(fg[3]).toBe(1);
        for (const [label, bg] of backgrounds) {
          expect(contrast(fg, bg), `--ip-syntax-${s} on ${label}`).toBeGreaterThanOrEqual(4.5);
        }
      });
    }

    it(`${name}: added and removed rows are soft tints that differ from each other`, () => {
      const add = token("--ip-diff-add-bg");
      const del = token("--ip-diff-del-bg");
      for (const t of [add, del]) expect(t[3]).toBeLessThanOrEqual(0.2);
      expect(add.slice(0, 3)).not.toEqual(del.slice(0, 3));
    });
  }

  it("diffviewer.css paints rows from the diff tokens and keeps a +/- gutter", () => {
    expect(diffCss).toMatch(/\.ip-dv-add\s*\{\s*background:\s*var\(--ip-diff-add-bg\)/);
    expect(diffCss).toMatch(/\.ip-dv-del\s*\{\s*background:\s*var\(--ip-diff-del-bg\)/);
    expect(diffCss).toMatch(/\.ip-dv-sign\s*\{/);
    for (const s of SYNTAX) expect(diffCss).toContain(`var(--ip-syntax-${s})`);
  });
});
