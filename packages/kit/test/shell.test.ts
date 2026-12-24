// The v2 top islands and navigator (#417, #313, #597): @inspa/kit/shell.css draws the master doc's E07 islands and
// their parts (SH-7 to SH-14, SH-17; SH-15 the depth switch is gone, 29 Nov) and the E03 navigator, zoom menu, minimap
// and empty canvas (SH-4 to SH-6) from project/editor2.css, at E02's geometry (islands 40 px, 4 px inset, 12 px
// radius, sh-2; buttons 32 px), on the inspa tokens only, light and dark.
// Parses the stylesheet: vitest stubs CSS imports. Sizes are resolved through the tokens to pixels.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const source = readFileSync(join(kit, "shell.css"), "utf8");
const css = strip(source);
const tokens = strip(readFileSync(join(kit, "tokens.css"), "utf8"));

/** The body of the first block that opens right after `head`, matched by brace depth. */
function block(src: string, head: string): string {
  const start = src.indexOf(head);
  if (start < 0) return "";
  const open = src.indexOf("{", start + head.length - 1);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open + 1, i);
  }
  throw new Error(`unbalanced braces after ${head}`);
}
/** Top-level rules (selector -> declarations), outside every at-rule. */
function rules(src: string): Map<string, string> {
  const out = new Map<string, string>();
  let depth = 0;
  let start = 0;
  let open = 0;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === "{" && depth++ === 0) open = i;
    else if (src[i] === "}" && --depth === 0) {
      const head = src.slice(start, open).trim();
      if (!head.startsWith("@")) out.set(head.replace(/\s+/g, " "), src.slice(open + 1, i));
      start = i + 1;
    } else if (src[i] === ";" && depth === 0) start = i + 1;
  }
  return out;
}
const top = rules(css);
const rule = (sel: string, from: Map<string, string> = top) => {
  const body = from.get(sel);
  if (body === undefined) throw new Error(`no rule ${sel}`);
  return body;
};
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`))?.[1]?.trim();

/** Custom properties declared in a block. */
function props(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1]!, m[2]!.trim());
  return out;
}
const lightRoot = props(block(tokens, ":root {"));
const darkRoot = props(block(block(tokens, "@media (prefers-color-scheme: dark) {"), ":root {"));

/** A declared length in px, with var() resolved through the light tokens. */
function px(value: string | undefined): number {
  if (value === undefined) throw new Error("no value");
  const v = value.replace(/var\((--[\w-]+)\)/g, (_, n: string) => lightRoot.get(n) ?? `<${n}?>`).trim();
  const m = v.match(/^(-?[\d.]+)px$/);
  if (!m) throw new Error(`not a px length: ${value} -> ${v}`);
  return Number(m[1]);
}

// Colours, for contrast: a token's value in a theme, a color-mix of tokens laid over the island's paper.
type Rgb = [number, number, number];
type Theme = "light" | "dark";
const raw = (name: string, theme: Theme): string => {
  const v = (theme === "dark" ? darkRoot.get(name) : undefined) ?? lightRoot.get(name);
  if (!v) throw new Error(`no ${theme} ${name}`);
  return v;
};
function rgba(c: string): [number, number, number, number] {
  const hex = c.match(/^#([0-9a-f]{6})$/i)?.[1];
  if (hex) return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16), 1];
  const fn = c.match(/^rgba?\(([^)]+)\)$/)?.[1];
  if (fn) {
    const [r, g, b, a = "1"] = fn.split(",").map((s) => s.trim());
    return [Number(r), Number(g), Number(b), Number(a)];
  }
  throw new Error(`can't parse ${c}`);
}
const over = (c: string | [number, number, number, number], bg: Rgb): Rgb => {
  const [r, g, b, a] = typeof c === "string" ? rgba(c) : c;
  return [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a)];
};
/** A colour as the stylesheet writes it (`var(--x)` or `color-mix(in srgb, var(--x) N%, var(--y) | transparent)`), on `bg`. */
function paint(value: string, theme: Theme, bg: Rgb): Rgb {
  const one = value.match(/^var\((--[\w-]+)\)$/)?.[1];
  if (one) return over(raw(one, theme), bg);
  const mix = value.match(/^color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, (?:var\((--[\w-]+)\)|transparent)\)$/);
  if (!mix) throw new Error(`can't paint ${value}`);
  const t = Number(mix[2]) / 100;
  const a = over(raw(mix[1]!, theme), bg);
  const b = mix[3] ? over(raw(mix[3], theme), bg) : bg;
  return [0, 1, 2].map((i) => a[i]! * t + b[i]! * (1 - t)) as Rgb;
}
const lum = (c: Rgb) =>
  c
    .map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    })
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
const paper = (theme: Theme) => over(raw("--paper", theme), [255, 255, 255]);
/** A rule's text colour on its own background, both over the island's paper. */
function ruleContrast(sel: string, theme: Theme, bgSel = sel): number {
  const ground = paint(decl(rule(bgSel), "background")!, theme, paper(theme));
  return contrast(paint(decl(rule(sel), "color")!, theme, ground), ground);
}

describe("@inspa/kit shell v2 (#417)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./shell.css"]).toBe("./shell.css");
    expect(pkg.files).toContain("shell.css");
  });

  it("segmented control (.v-seg, the fidelity dial and runs filter): a 2 px padded fill track of 28 px items; .on on paper", () => {
    const seg = rule(".v-seg");
    expect(px(decl(seg, "padding"))).toBe(2);
    expect(px(decl(seg, "gap"))).toBe(2);
    expect(decl(seg, "background")).toBe("var(--fill)");
    const item = rule(".v-seg > *");
    expect(px(decl(item, "height"))).toBe(28);
    expect(decl(item, "padding")).toBe("0 10px");
    expect(px(decl(item, "font-size"))).toBe(12);
    // 28 + 2 x 2 = 32: the switch is a button's height.
    expect(px(decl(item, "height")) + 2 * px(decl(seg, "padding"))).toBe(32);
    const on = rule('.v-seg > :is(.on, [aria-pressed="true"], [aria-checked="true"])');
    expect(decl(on, "background")).toBe("var(--seg-on)");
    expect(decl(on, "box-shadow")).toBe("var(--sh-1)");
    expect(decl(on, "color")).toBe("var(--ink)");
    for (const theme of ["light", "dark"] as const) expect(ruleContrast(".v-seg > *", theme, ".v-seg")).toBeGreaterThanOrEqual(4.5);
  });

  it("SH-15 is gone and the words are 29 Nov's: no depth switch role, no Hand off", () => {
    expect(source).not.toMatch(/Hand off/);
    expect(source).not.toMatch(/\.v-seg\s+the depth switch/);
    // .v-seg stays: the fidelity dial (FR-18) and the runs filter use it.
    expect(top.has(".v-seg")).toBe(true);
  });
});
