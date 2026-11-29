// The composer (#420, a slice of #313): @inspa/kit/composer.css draws the v2 editor's composer (master doc › E10,
// project/editor2.css: v-comp, v-in, v-chip2, v-send, v-sugg) with the board's sizes, on the inspa tokens only, readable
// in light, dark and .e-dark, with same-frame hover and press and the kit focus ring. It writes only the scoped
// overrides of the shared .v-ib (#417) and .v-li / .v-gh (#418). Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const css = strip(readFileSync(join(kit, "composer.css"), "utf8"));
const tokens = strip(readFileSync(join(kit, "tokens.css"), "utf8"));
const tokensDark = strip(readFileSync(join(kit, "tokens-dark.css"), "utf8"));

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

// The three sheets a composer can sit on: light (:root), the OS dark block, and .e-dark.
const light = block(tokens, ":root {");
const darkMedia = block(block(tokens, "@media (prefers-color-scheme: dark) {"), ":root {");
const eDark = block(tokensDark, ".e-dark {");
const themes = { light, "dark (OS)": darkMedia, ".e-dark": eDark } as const;
const names = (sheet: string) => new Set([...sheet.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!));

/** A token's value in a theme (falling back to :root, as the cascade does), aliases resolved. */
function value(theme: string, name: string): string {
  const own = (sheet: string) => sheet.match(new RegExp(`(?:^|[;\\s])${name}:\\s*([^;]+);`))?.[1]?.trim();
  const v = own(theme) ?? own(light);
  if (!v) throw new Error(`no token ${name}`);
  const alias = v.match(/^var\((--[\w-]+)\)$/)?.[1];
  return alias ? value(theme, alias) : v;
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
  [r, g, b]
    .map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    })
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
const contrast = (a: Rgba, b: Rgba) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
/** Text token on a stack of grounds, back to front (a tint over the field over the composer's paper). */
const ratio = (theme: string, text: string, ...grounds: string[]) => {
  const bg = grounds.map((g) => parse(value(theme, g))).reduce((under, g) => over(g, under), [0, 0, 0, 1] as Rgba);
  return contrast(parse(value(theme, text)), bg);
};

describe("@inspa/kit composer (#420)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./composer.css"]).toBe("./composer.css");
    expect(pkg.files).toContain("composer.css");
  });

  it("CM-1 frame: a 48 px capsule, 6 px padding, 2 px gap, 14 px radius, sh-2 on paper; the area can squeeze it", () => {
    const comp = rule(".v-comp");
    expect(decl(comp, "height")).toBe("48px");
    expect(decl(comp, "padding")).toBe("6px");
    expect(decl(comp, "gap")).toBe("2px");
    expect(decl(comp, "border-radius")).toBe("14px");
    expect(decl(comp, "background")).toBe("var(--paper)");
    expect(decl(comp, "box-shadow")).toBe("var(--sh-2)");
    expect(decl(comp, "box-sizing")).toBe("border-box");
    // SY-5: a cap on the capsule is what lets the input shrink to its 280 px floor.
    expect(decl(comp, "max-width")).toBe("calc(100% - 24px)");
    // Placing it (centred on the canvas area, 12 px up) is the editor's: the kit doesn't position it.
    expect(decl(comp, "position")).toBeUndefined();
  });

  it("CM-2 tools: .v-comp .v-ib is 34 px at 9 px radius, and only that (the base .v-ib is #417's)", () => {
    const ib = rule(".v-comp .v-ib");
    expect(decl(ib, "width")).toBe("34px");
    expect(decl(ib, "height")).toBe("34px");
    expect(decl(ib, "border-radius")).toBe("9px");
    // Same specificity as .v-ib:hover and .v-ib--ink: a fill or colour here would fight them on load order.
    expect(
      ib
        .split(";")
        .map((d) => d.trim())
        .filter(Boolean),
    ).toHaveLength(3);
    // This slice never writes the shared primitives themselves.
    for (const sel of top.keys()) expect(sel).not.toMatch(/^\.v-(?:ib|li|gh|sep|div|menu)\b/);
  });

  it("CM-3 input: 440 x 36 on the fill at 9 px radius, down to 280 px; placeholder muted, typed text ink, both ellipsise", () => {
    const vin = rule(".v-in");
    expect(decl(vin, "height")).toBe("36px");
    expect(decl(vin, "width")).toBe("440px");
    expect(decl(vin, "min-width")).toBe("280px");
    expect(decl(vin, "flex")).toBe("0 1 auto");
    expect(decl(vin, "border-radius")).toBe("9px");
    expect(decl(vin, "padding")).toBe("0 4px 0 10px");
    expect(decl(vin, "background")).toBe("var(--fill)");
    expect(decl(vin, "color")).toBe("var(--muted)");
    expect(decl(vin, "font-size")).toBe("var(--fs-ui)");
    expect(tokens).toMatch(/--fs-ui:\s*13px;/);
    for (const part of [".v-in .ph", ".v-in .t"]) {
      expect(decl(rule(part), "text-overflow")).toBe("ellipsis");
      expect(decl(rule(part), "white-space")).toBe("nowrap");
      expect(decl(rule(part), "overflow")).toBe("hidden");
    }
    expect(decl(rule(".v-in .t"), "color")).toBe("var(--ink)");
    const field = rule(".v-in :is(input, textarea)");
    expect(decl(field, "background")).toBe("transparent");
    expect(decl(field, "color")).toBe("var(--ink)");
    expect(decl(field, "text-overflow")).toBe("ellipsis");
    expect(decl(rule(".v-in :is(input, textarea)::placeholder"), "color")).toBe("var(--muted)");
  });

  it("CM-3 focus: --focus and :focus-within are paper with a line-strong inset; hover is an instant fill", () => {
    const focused = rule(".v-in:is(.v-in--focus, :focus-within)");
    expect(decl(focused, "background")).toBe("var(--paper)");
    expect(decl(focused, "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
    expect(decl(rule(".v-in:hover"), "background")).toBe("var(--fill-hover)");
    // Focus is declared after hover at the same specificity, so a hovered, focused field stays paper.
    expect(css.indexOf(".v-in:is(.v-in--focus")).toBeGreaterThan(css.indexOf(".v-in:hover"));
  });

  it("CM-4 chips: 24 px at 5 px radius, mono 500 11 in ink-2 on the fill with a line-strong inset; targets are blue", () => {
    const chip = rule(".v-chip2");
    expect(decl(chip, "height")).toBe("24px");
    expect(decl(chip, "border-radius")).toBe("5px");
    expect(decl(chip, "padding")).toBe("0 7px");
    expect(decl(chip, "gap")).toBe("5px");
    expect(decl(chip, "background")).toBe("var(--fill)");
    expect(decl(chip, "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
    expect(decl(chip, "color")).toBe("var(--ink-2)");
    expect(decl(chip, "font")).toBe("var(--fw-medium) var(--fs-label) / 1 var(--mono)");
    expect(decl(chip, "text-overflow")).toBe("ellipsis");
    expect(tokens).toMatch(/--fw-medium:\s*500;/);
    expect(tokens).toMatch(/--fs-label:\s*11px;/);
    // E10: "The chip is blue because it is the selection." Blue means selected, and only here.
    const sel = rule(".v-chip2--sel");
    expect(decl(sel, "background")).toBe("var(--sel-soft)");
    expect(decl(sel, "box-shadow")).toBe("inset 0 0 0 1px var(--sel)");
    expect(decl(sel, "color")).toBe("var(--sel-text)");
    // Keyboard focus keeps the chip's own hairline inside the kit ring.
    expect(decl(rule(".v-chip2:focus-visible"), "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong), var(--focus-ring)");
    expect(decl(rule(".v-chip2--sel:focus-visible"), "box-shadow")).toBe("inset 0 0 0 1px var(--sel), var(--focus-ring)");
  });

  it("CM-10 send: 28 px at 7 px radius, on-ink on ink; off is muted on fill-on with no hover; the kit ring on focus", () => {
    const send = rule(".v-send");
    expect(decl(send, "width")).toBe("28px");
    expect(decl(send, "height")).toBe("28px");
    expect(decl(send, "border-radius")).toBe("7px");
    expect(decl(send, "background")).toBe("var(--ink)");
    expect(decl(send, "color")).toBe("var(--on-ink)");
    expect(decl(send, "border")).toBe("0");
    const off = rule('.v-send:is(.v-send--off, :disabled, [aria-disabled="true"])');
    expect(decl(off, "background")).toBe("var(--fill-on)");
    expect(decl(off, "color")).toBe("var(--muted)");
    expect(decl(off, "opacity")).toBeUndefined();
    expect(decl(off, "pointer-events")).toBe("none");
    // Hover and press only when there is something to send, so off never darkens under the pointer.
    expect(decl(rule('.v-send:not(.v-send--off, :disabled, [aria-disabled="true"]):is(:hover, :active)'), "background")).toBe("var(--ink-2)");
    const focus = rule(".v-send:focus-visible");
    expect(decl(focus, "outline")).toBe("none");
    expect(decl(focus, "box-shadow")).toBe("var(--focus-ring)");
  });

  it("CM-11 suggestions: 720 px, 6 px padding, 12 px radius, sh-3 on the floating ground; 32 px rows with .k2", () => {
    const sugg = rule(".v-sugg");
    expect(decl(sugg, "width")).toBe("720px");
    expect(decl(sugg, "padding")).toBe("6px");
    expect(decl(sugg, "border-radius")).toBe("12px");
    expect(decl(sugg, "box-shadow")).toBe("var(--sh-3)");
    // --float is paper in light (the doc's value) and one step up in dark (#297: menus and popovers float).
    expect(decl(sugg, "background")).toBe("var(--float)");
    expect(value(light, "--float")).toBe(value(light, "--paper"));
    const li = rule(".v-sugg .v-li");
    expect(decl(li, "height")).toBe("32px");
    expect(decl(li, "margin")).toBe("0");
    // Inner radius = outer minus padding.
    expect(decl(li, "border-radius")).toBe("6px");
    // Self-sufficient before menu.css (#418), yet no fill or colour, so its --on / --sel / --dim still apply after.
    expect(decl(li, "display")).toBe("flex");
    expect(decl(li, "padding")).toBe("0 8px");
    expect(decl(li, "background")).toBeUndefined();
    expect(decl(li, "color")).toBeUndefined();
    const gh = rule(".v-sugg .v-gh");
    expect(decl(gh, "padding")).toBe("8px 8px 4px");
    expect(decl(gh, "color")).toBe("var(--muted)");
    expect(decl(gh, "font")).toBe("var(--fw-semibold) var(--fs-label) / var(--lh-label) var(--sans)");
    const k2 = rule(".v-sugg .v-li .k2");
    expect(decl(k2, "margin-left")).toBe("auto");
    expect(decl(k2, "display")).toBe("inline-flex");
    expect(decl(k2, "gap")).toBe("3px");
    expect(decl(rule(".v-sugg .v-li:hover"), "background")).toBe("var(--fill-hover)");
    const on = rule('.v-sugg .v-li:is(.v-li--on, [aria-selected="true"])');
    expect(decl(on, "background")).toBe("var(--fill)");
    expect(decl(on, "font-weight")).toBe("var(--fw-semibold)");
    // The highlighted row stays highlighted under the pointer.
    expect(css.indexOf(".v-sugg .v-li:is(.v-li--on")).toBeGreaterThan(css.indexOf(".v-sugg .v-li:hover"));
  });

  it("dark: the highlighted suggestion row steps up to --fill-hover (--fill-on hovered) in OS dark, [data-theme=dark] and .e-dark", () => {
    // --fill on --float is a 1.05:1 step in dark (invisible); --fill-hover is the kit menu's dark highlight (#297).
    const on = '.v-sugg .v-li:is(.v-li--on, [aria-selected="true"])';
    const os = rules(block(css, "@media (prefers-color-scheme: dark) {"));
    const contexts = {
      "dark (OS)": [os, ':root:not([data-theme="light"]) '],
      "[data-theme=dark]": [top, ':root[data-theme="dark"] '],
      ".e-dark": [top, ".e-dark "],
    } as const;
    for (const [name, [sheet, scope]] of Object.entries(contexts)) {
      expect(decl(sheet.get(scope + on) ?? "", "background"), name).toBe("var(--fill-hover)");
      expect(decl(sheet.get(scope + on + ":hover") ?? "", "background"), name).toBe("var(--fill-on)");
    }
    // And the step it buys is real in both dark sheets: --fill-hover and --fill-on both differ from --float and --fill.
    for (const sheet of [darkMedia, eDark]) {
      const fill = value(sheet, "--fill");
      const hover = value(sheet, "--fill-hover");
      const press = value(sheet, "--fill-on");
      expect(new Set([value(sheet, "--float"), fill, hover, press]).size).toBe(4);
      // QA on #426: the highlight reads as a real step on the suggestions ground (--fill alone is ~1.05:1 here).
      expect(ratio(sheet, "--fill-hover", "--float")).toBeGreaterThanOrEqual(1.15);
      expect(ratio(sheet, "--fill-on", "--float")).toBeGreaterThanOrEqual(1.15);
    }
    // Light keeps the doc's --fill.
    expect(decl(rule(on), "background")).toBe("var(--fill)");
  });

  it("uses only the inspa tokens: no literal colour anywhere", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(\s*\d/);
    expect(css).not.toMatch(/(?<![\w-])(?:white|black)(?![\w-])/);
  });

  it("every token it reads is defined, and every one dark changes is in .e-dark too", () => {
    const used = new Set([...css.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!));
    expect(used.size).toBeGreaterThan(10);
    const inLight = names(light);
    const inDarkMedia = names(darkMedia);
    const inEDark = names(eDark);
    for (const name of used) {
      expect(inLight, name).toContain(name);
      if (inDarkMedia.has(name)) expect(inEDark, name).toContain(name);
    }
    // The colours it reads all change in dark, so each one must be in both dark sheets.
    for (const name of [
      "--paper",
      "--fill",
      "--fill-hover",
      "--fill-on",
      "--ink",
      "--ink-2",
      "--muted",
      "--on-ink",
      "--line-strong",
      "--sel",
      "--sel-soft",
      "--sel-text",
      "--float",
      "--sh-2",
      "--sh-3",
      "--focus-ring",
    ]) {
      expect(used, name).toContain(name);
      expect(inEDark, name).toContain(name);
    }
  });

  it("nothing moves: no transition or animation, so hover and press are instant and reduced motion has nothing to stop", () => {
    expect(css).not.toMatch(/\b(?:transition|animation)\s*:/);
  });

  for (const [theme, sheet] of Object.entries(themes)) {
    it(`text reads at AA (4.5:1) in ${theme}: placeholder, typed text, chips, send, suggestions`, () => {
      // CM-3 placeholder at rest, hovered and focused; typed text at rest and focused.
      expect(ratio(sheet, "--muted", "--paper", "--fill")).toBeGreaterThanOrEqual(4.5);
      expect(ratio(sheet, "--muted", "--paper", "--fill-hover")).toBeGreaterThanOrEqual(4.5);
      expect(ratio(sheet, "--muted", "--paper")).toBeGreaterThanOrEqual(4.5);
      expect(ratio(sheet, "--ink", "--paper", "--fill")).toBeGreaterThanOrEqual(4.5);
      // CM-4 chips, in the field at rest (fill) and focused (paper).
      expect(ratio(sheet, "--ink-2", "--paper", "--fill")).toBeGreaterThanOrEqual(4.5);
      expect(ratio(sheet, "--sel-text", "--paper", "--fill", "--sel-soft")).toBeGreaterThanOrEqual(4.5);
      expect(ratio(sheet, "--sel-text", "--paper", "--sel-soft")).toBeGreaterThanOrEqual(4.5);
      // CM-10 send, ready.
      expect(ratio(sheet, "--on-ink", "--ink")).toBeGreaterThanOrEqual(4.5);
      // CM-11 group heads and details on the floating ground; rows hovered and highlighted.
      expect(ratio(sheet, "--muted", "--float")).toBeGreaterThanOrEqual(4.5);
      expect(ratio(sheet, "--ink", "--float", "--fill")).toBeGreaterThanOrEqual(4.5);
      expect(ratio(sheet, "--muted", "--float", "--fill")).toBeGreaterThanOrEqual(4.5);
      expect(ratio(sheet, "--muted", "--float", "--fill-hover")).toBeGreaterThanOrEqual(4.5);
    });
  }
});
