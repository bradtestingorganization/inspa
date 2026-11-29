// Stylesheet helpers for the kit's v2 tests (#418): parse a kit stylesheet into its top-level rules, read the inspa
// tokens in light, in the tokens.css dark block and in tokens-dark.css's `.e-dark`, and measure contrast on the
// composited ground. Vitest stubs CSS imports, so the tests read the files.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
export const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
export const read = (file: string) => strip(readFileSync(join(kit, file), "utf8"));

/** The body of the first block that opens right after `head`, matched by brace depth. */
export function block(src: string, head: string): string {
  const start = src.indexOf(head);
  if (start < 0) throw new Error(`no block ${head}`);
  const open = src.indexOf("{", start + head.length - 1);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open + 1, i);
  }
  throw new Error(`unbalanced braces after ${head}`);
}

/** Top-level rules (selector -> declarations), outside every at-rule. */
export function rules(src: string): Map<string, string> {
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

/** A lookup of `rules(src)` that throws on a missing selector. */
export function ruleOf(src: string): (sel: string) => string {
  const top = rules(src);
  return (sel) => {
    const body = top.get(sel);
    if (body === undefined) throw new Error(`no rule ${sel}`);
    return body;
  };
}

export const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`))?.[1]?.trim();

// The token sets: light (:root), the tokens.css dark block, `.e-dark`, and Neutral light's `.e-neutral` (#463).
export const tokens = read("tokens.css");
export const light = block(tokens, ":root {");
export const dark = block(block(tokens, "@media (prefers-color-scheme: dark) {"), ":root {");
export const eDark = block(read("tokens-dark.css"), ".e-dark {");
export const eNeutral = block(read("tokens-neutral.css"), ".e-neutral {");

/** Custom properties declared in a block. */
export const names = (body: string) => new Set([...body.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!));
/** Every `var(--x)` a stylesheet reads. */
export const used = (css: string) => new Set([...css.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]!));

/** Tokens that are the same in both themes by design: the user's app is never recoloured, and things drawn over it
 *  keep one colour: measurements (--measure, tokens.css "Canvas kit") and the canvas note (--sticky). */
export const SAME_IN_BOTH = new Set(["--white", "--app-ink", "--measure", "--measure-soft", "--sticky", "--sticky-ink"]);

/**
 * Problems with the tokens a stylesheet reads: each must be an inspa token (in tokens.css :root), and each that turns
 * dark must turn dark under `.e-dark` too: a colour token (a literal colour in light) is redeclared in the tokens.css
 * dark block and in `.e-dark` unless it is the same in both themes, every token the dark block redeclares is in
 * `.e-dark`, and an alias built on tokens that change is redeclared in `.e-dark` (custom properties resolve where they
 * are declared). `local` names the file's own custom properties (set by the caller, like --e-i).
 */
export function tokenProblems(css: string, local: string[]): string[] {
  const rootNames = names(light);
  const darkNames = names(dark);
  const eDarkNames = names(eDark);
  const problems: string[] = [];
  for (const name of used(css)) {
    if (local.includes(name)) continue;
    if (!rootNames.has(name)) {
      problems.push(`${name} is not an inspa token`);
      continue;
    }
    const value = light.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1] ?? "";
    const colour = /^(#|rgba?\()/.test(value);
    const alias = [...value.matchAll(/var\(\s*(--[\w-]+)/g)].some((m) => darkNames.has(m[1]!));
    if (colour && !SAME_IN_BOTH.has(name) && !darkNames.has(name)) problems.push(`${name} has no dark value`);
    if (darkNames.has(name) && !eDarkNames.has(name)) problems.push(`${name} is dark in tokens.css but not in .e-dark`);
    if (alias && !eDarkNames.has(name)) problems.push(`${name} reads dark tokens but is not redeclared in .e-dark`);
  }
  return problems;
}

// Colours: a token's value as RGBA, in a theme (falling back to light for tokens dark leaves alone).
type RGBA = [number, number, number, number];
export function colour(theme: string, name: string): RGBA {
  const v = theme.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1] ?? light.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1];
  if (!v) throw new Error(`no token ${name}`);
  const hex = v.match(/^#([0-9a-f]{6})$/i)?.[1];
  if (hex) return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).concat(1) as RGBA;
  const rgba = v.match(/^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/);
  if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), Number(rgba[4])];
  const alias = v.match(/^var\((--[\w-]+)\)$/)?.[1];
  if (alias) return colour(theme, alias);
  throw new Error(`${name} is not a plain colour: ${v}`);
}
/** `top` at `alpha` (times its own alpha) over an opaque `under`. */
export const over = (top: RGBA, under: RGBA, alpha = 1): RGBA => {
  const t = top[3] * alpha;
  return [0, 1, 2].map((i) => top[i]! * t + under[i]! * (1 - t)).concat(1) as RGBA;
};
const lum = (c: RGBA) => {
  const [r, g, b] = c.slice(0, 3).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
export const contrast = (a: RGBA, b: RGBA) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
