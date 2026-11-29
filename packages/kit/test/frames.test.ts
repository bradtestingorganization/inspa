// Frames (#313): @inspa/kit/frames.css draws the E00 overhaul's frame header with its per-frame state switcher, the
// frame's other states stacked behind it and the flow arrows between frames, with the master doc's sizes
// (project/editor.css), on the inspa tokens only. Nothing in it moves (docs/polish.md: hover and press are instant).
// Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const css = strip(readFileSync(join(kit, "frames.css"), "utf8"));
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
const rule = (sel: string) => {
  const body = top.get(sel);
  if (body === undefined) throw new Error(`no rule ${sel}`);
  return body;
};
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`))?.[1]?.trim();

// Contrast of the switcher's text, from the token values in each theme.
const light = block(tokens, ":root {");
const dark = block(block(tokens, "@media (prefers-color-scheme: dark) {"), ":root {");
const hex = (theme: string, name: string): number[] => {
  const v = theme.match(new RegExp(`${name}:\\s*#([0-9a-f]{6});`, "i"))?.[1] ?? light.match(new RegExp(`${name}:\\s*#([0-9a-f]{6});`, "i"))?.[1];
  if (!v) throw new Error(`no hex token ${name}`);
  return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16));
};
const mix = (a: number[], b: number[], t: number) => a.map((c, i) => c * t + b[i]! * (1 - t));
const lum = (rgb: number[]) => {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

describe("@inspa/kit frames (#313)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./frames.css"]).toBe("./frames.css");
    expect(pkg.files).toContain("frames.css");
  });

  it("frame header: 12 px ink-2 on one line, the name semibold in ink, the route in 11 px mono muted", () => {
    const fh = rule(".e-fh");
    expect(decl(fh, "position")).toBe("absolute");
    expect(decl(fh, "gap")).toBe("6px");
    // As tall as the switcher (18 + 2 x 2), so a header without states lines up with one that has them.
    expect(decl(fh, "min-height")).toBe("22px");
    expect(decl(fh, "color")).toBe("var(--ink-2)");
    expect(decl(fh, "white-space")).toBe("nowrap");
    expect(decl(fh, "font")).toBe("var(--fw-regular) var(--fs-small) / var(--lh-small) var(--sans)");
    expect(tokens).toMatch(/--fs-small:\s*12px;/);
    expect(decl(rule(".e-fh b"), "color")).toBe("var(--ink)");
    expect(decl(rule(".e-fh b"), "font-weight")).toBe("var(--fw-semibold)");
    expect(decl(rule(".e-fh .m"), "font-family")).toBe("var(--mono)");
    expect(decl(rule(".e-fh .m"), "font-size")).toBe("var(--fs-label)");
    expect(tokens).toMatch(/--fs-label:\s*11px;/);
    expect(decl(rule(".e-fh .m"), "color")).toBe("var(--muted)");
  });

  it("state switcher: a 2 px padded capsule with a hairline, 18 px states at 10.5 px, the shown one in ink", () => {
    const st = rule(".e-states");
    expect(decl(st, "display")).toBe("inline-flex");
    expect(decl(st, "gap")).toBe("1px");
    expect(decl(st, "padding")).toBe("2px");
    expect(decl(st, "border-radius")).toBe("6px");
    expect(decl(st, "box-shadow")).toBe("inset 0 0 0 1px var(--line)");
    expect(decl(st, "background")).toBe("color-mix(in srgb, var(--paper) 70%, transparent)");
    const item = rule(".e-states > *");
    expect(decl(item, "height")).toBe("18px");
    expect(decl(item, "padding")).toBe("0 6px");
    expect(decl(item, "border-radius")).toBe("4px");
    expect(decl(item, "color")).toBe("var(--muted)");
    expect(decl(item, "font")).toBe("var(--fw-regular) 10.5px / 1 var(--sans)");
    // A real <button> loses the browser's chrome.
    expect(decl(item, "border")).toBe("0");
    expect(decl(item, "margin")).toBe("0");
    const on = rule(
      '.e-states > :is(.on, [aria-pressed="true"], [aria-checked="true"]), .e-states > :is(.on, [aria-pressed="true"], [aria-checked="true"]):is(:hover, :active)',
    );
    expect(decl(on, "background")).toBe("var(--ink)");
    expect(decl(on, "color")).toBe("var(--on-ink)");
  });

  it("switcher states: hover and press change the fill, focus shows the field ring, disabled dims", () => {
    expect(decl(rule(".e-states > :hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".e-states > :active"), "background")).toBe("var(--fill-on)");
    const focus = rule(".e-states > :focus-visible");
    expect(decl(focus, "outline")).toBe("none");
    expect(decl(focus, "box-shadow")).toBe("0 0 0 1px var(--paper), 0 0 0 3px var(--sel)");
    expect(decl(rule('.e-states > :is(:disabled, [aria-disabled="true"])'), "opacity")).toBe("0.45");
  });

  it("switcher text reads in both themes: muted on the capsule over the canvas, on-ink on ink, at least 4.5:1", () => {
    for (const theme of [light, dark]) {
      const capsule = mix(hex(theme, "--paper"), hex(theme, "--canvas"), 0.7);
      expect(contrast(hex(theme, "--muted"), capsule)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(hex(theme, "--on-ink"), hex(theme, "--ink"))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(hex(theme, "--muted"), hex(theme, "--canvas"))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("stacked states: app-white sheets on sh-1 with the frame's box, --e-i x 6 px behind it", () => {
    const b = rule(".e-behind");
    expect(decl(b, "position")).toBe("absolute");
    expect(decl(b, "background")).toBe("var(--white)");
    expect(decl(b, "box-shadow")).toBe("var(--sh-1)");
    expect(decl(b, "border-radius")).toBe("4px");
    expect(decl(b, "translate")).toBe("calc(var(--e-i, 1) * 6px) calc(var(--e-i, 1) * 6px)");
    // --white is the one colour the dark theme leaves alone: the user's app is never recoloured.
    expect(dark).not.toMatch(/--white:/);
  });

  it("flow arrow: a 1.5 px muted line with a 6 x 8 px head, kept that size on screen at any zoom; --down turns it", () => {
    const f = rule(".e-flow");
    expect(decl(f, "--e-px")).toBe("calc(1px / var(--k-zoom, 1))");
    expect(decl(f, "height")).toBe("0");
    expect(decl(f, "border-top")).toBe("calc(1.5 * var(--e-px)) solid var(--muted)");
    expect(decl(f, "pointer-events")).toBe("none");
    const head = rule(".e-flow::after");
    expect(decl(head, "content")).toBe('""');
    expect(decl(head, "border")).toBe("calc(4 * var(--e-px)) solid transparent");
    expect(decl(head, "border-left")).toBe("calc(6 * var(--e-px)) solid var(--muted)");
    expect(decl(head, "border-right")).toBe("0");
    expect(decl(rule(".e-flow--down"), "transform")).toBe("rotate(90deg)");
    expect(decl(rule(".e-flow--down"), "transform-origin")).toBe("0 0");
  });

  it("uses only the inspa tokens: no literal colour anywhere", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(\s*\d/);
    expect(css).not.toMatch(/(?<![-\w])(?:white|black)(?![-\w])/);
  });

  it("nothing moves: no transition or animation (hover and press are instant; the frame's crossfade is the canvas kit's)", () => {
    expect(css).not.toMatch(/\b(?:transition|animation)\s*:/);
    expect(css).not.toMatch(/@keyframes/);
  });
});
