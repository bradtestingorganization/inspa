// The inspector pieces (#313): @inspa/kit/inspector.css draws the E00 overhaul's scope chip, token row, "Used on"
// thumbnails and Behaviour change flag with the master doc's sizes (project/editor.css), on the inspa tokens only, with
// readable text in light and dark and the field ring on keyboard focus. Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const raw = readFileSync(join(kit, "inspector.css"), "utf8");
const css = raw.replace(/\/\*[\s\S]*?\*\//g, "");
const tokens = readFileSync(join(kit, "tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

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

/** A token's value in the light sheet (`:root`) or the dark one (the prefers-color-scheme block). */
function token(name: string, theme: "light" | "dark"): string {
  const at = theme === "light" ? 0 : tokens.indexOf("prefers-color-scheme: dark");
  const m = tokens.slice(at).match(new RegExp(`${name}:\\s*([^;]+);`));
  if (!m?.[1]) throw new Error(`no ${theme} ${name}`);
  return m[1].trim();
}
type Rgba = [number, number, number, number];
function parse(c: string): Rgba {
  const hex = c.match(/^#([0-9a-f]{6})$/i)?.[1];
  if (hex) return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).concat(1) as Rgba;
  const fn = c.match(/^rgba?\(([^)]+)\)$/)?.[1];
  if (fn) {
    const [r, g, b, a = "1"] = fn.split(",").map((s) => s.trim());
    return [Number(r), Number(g), Number(b), Number(a)];
  }
  throw new Error(`can't parse ${c}`);
}
const over = (fg: Rgba, bg: Rgba): Rgba => [0, 1, 2].map((i) => fg[i]! * fg[3] + bg[i]! * (1 - fg[3])).concat(1) as Rgba;
const lum = ([r, g, b]: Rgba) =>
  [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
const contrast = (a: Rgba, b: Rgba) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
/** Text token on a tint token, both laid over the panel's paper. */
const onTint = (text: string, tint: string, theme: "light" | "dark") => {
  const paper = parse(token("--paper", theme));
  return contrast(parse(token(text, theme)), over(parse(token(tint, theme)), paper));
};
const ring = "0 0 0 1px var(--paper), 0 0 0 3px var(--sel)";

describe("@inspa/kit inspector pieces (#313)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./inspector.css"]).toBe("./inspector.css");
    expect(pkg.files).toContain("inspector.css");
  });

  it("scope chip: a 22 px mono pill, 8 px padding, selection text on the selection tint", () => {
    const s = rule(".e-scope");
    expect(decl(s, "height")).toBe("22px");
    expect(decl(s, "padding")).toBe("0 8px");
    expect(decl(s, "border-radius")).toBe("var(--r-pill)");
    expect(decl(s, "background")).toBe("var(--sel-soft)");
    expect(decl(s, "color")).toBe("var(--sel-text)");
    expect(decl(s, "font")).toBe("var(--fw-semibold) var(--fs-label) / 1 var(--mono)");
    expect(tokens).toMatch(/--fs-label:\s*11px;/);
  });

  it("token row: 30 px on the fill, a 14 px swatch with a hairline, a mono role pushed right", () => {
    const t = rule(".e-token");
    expect(decl(t, "height")).toBe("var(--control)");
    expect(tokens).toMatch(/--control:\s*30px;/);
    expect(decl(t, "padding")).toBe("0 8px");
    expect(decl(t, "gap")).toBe("8px");
    expect(decl(t, "border-radius")).toBe("6px");
    expect(decl(t, "background")).toBe("var(--fill)");
    expect(decl(t, "overflow")).toBe("hidden");
    const sw = rule(".e-token i");
    expect(decl(sw, "width")).toBe("14px");
    expect(decl(sw, "height")).toBe("14px");
    expect(decl(sw, "border-radius")).toBe("4px");
    expect(decl(sw, "box-shadow")).toBe("inset 0 0 0 1px color-mix(in srgb, var(--ink) 15%, transparent)");
    const v = rule(".e-token .v");
    expect(decl(v, "margin-left")).toBe("auto");
    expect(decl(v, "font-family")).toBe("var(--mono)");
    expect(decl(v, "color")).toBe("var(--muted)");
  });

  it("token row as a button: same-frame hover and press fills, the field ring on keyboard focus", () => {
    expect(decl(rule(":is(button, a).e-token:hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(":is(button, a).e-token:active"), "background")).toBe("var(--fill-on)");
    expect(decl(rule(":is(button, a).e-token:focus-visible"), "box-shadow")).toBe(ring);
    expect(decl(rule(":is(button, a).e-token:focus-visible"), "outline")).toBe("none");
    expect(css).not.toMatch(/transition|animation/);
  });

  it("Used on: 38 x 26 white thumbnails 4 px apart with a hairline; a hit gets 1.5 px of --note", () => {
    expect(decl(rule(".e-blast"), "gap")).toBe("4px");
    const th = rule(".e-blast > *");
    expect(decl(th, "width")).toBe("38px");
    expect(decl(th, "height")).toBe("26px");
    expect(decl(th, "border-radius")).toBe("var(--r-1)");
    expect(tokens).toMatch(/--r-1:\s*3px;/);
    expect(decl(th, "background")).toBe("var(--white)");
    expect(decl(th, "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
    expect(decl(rule(".e-blast > :is(.hit, [data-hit])"), "box-shadow")).toBe("inset 0 0 0 1.5px var(--note)");
    expect(decl(rule(".e-blast > :is(button, a):focus-visible"), "box-shadow")).toContain(ring);
    expect(decl(rule(".e-blast > :is(button, a):is(.hit, [data-hit]):focus-visible"), "box-shadow")).toBe(
      `inset 0 0 0 1.5px var(--note), ${ring}`,
    );
  });

  it("Behaviour change flag: a 20 px tag, 7 px padding, warning text on the warning tint", () => {
    const f = rule(".e-flag");
    expect(decl(f, "height")).toBe("20px");
    expect(decl(f, "padding")).toBe("0 7px");
    expect(decl(f, "border-radius")).toBe("4px");
    expect(decl(f, "background")).toBe("var(--warn-soft)");
    expect(decl(f, "color")).toBe("var(--warn-text)");
    expect(decl(f, "font-weight")).toBe("var(--fw-semibold)");
  });

  it("chip and flag text reads at 4.5:1 on its tint in light and dark", () => {
    for (const theme of ["light", "dark"] as const) {
      expect(onTint("--sel-text", "--sel-soft", theme)).toBeGreaterThanOrEqual(4.5);
      expect(onTint("--warn-text", "--warn-soft", theme)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("uses only the inspa tokens: no raw colour in the file", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i);
    for (const v of css.matchAll(/var\((--[a-z0-9-]+)\)/g)) expect(tokens, `${v[1]} is a token`).toContain(`${v[1]}:`);
  });
});
