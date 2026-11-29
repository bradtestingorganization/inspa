// The composer (#420, a slice of #313): @inspa/kit/composer.css draws the v2 editor's composer (master doc › E10,
// project/editor2.css: v-comp, v-in, v-chip2, v-send, v-sugg) with the board's sizes, on the inspa tokens only, readable
// in light, dark and .e-dark, with same-frame hover and press and the kit focus ring. It writes only the scoped
// overrides of the shared .v-ib (#417) and .v-li / .v-gh (#418). Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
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
/** The sheet without its one motion block (#607's level meter), for the "nothing else moves" checks. */
const still = css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[^}]*\}\s*\}/, "");
/** The level meter's own inputs (#607): --level is written by the editor, --v-level and --f are the meter's. */
const meterVars = new Set(["--level", "--v-level", "--f"]);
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
    // QA on #426: hover on the highlighted row and press on any row outrank menu.css's (0,3,0) row states, and press
    // comes after, so a pressed row is fill-on whichever file loads last (the cascade itself is checked below).
    expect(decl(rule('.v-sugg .v-li:is(.v-li--on, [aria-selected="true"]):hover'), "background")).toBe("var(--fill-hover)");
    const press = '.v-sugg .v-li:not(:disabled, [aria-disabled="true"], [data-disabled]):active';
    expect(decl(rule(press), "background")).toBe("var(--fill-on)");
    expect(css.indexOf(press)).toBeGreaterThan(css.indexOf('.v-sugg .v-li:is(.v-li--on, [aria-selected="true"]):hover'));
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
    const used = new Set([...css.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!).filter((n) => !meterVars.has(n)));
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

  it("nothing moves but the level meter: hover and press are instant; the meter's one transition is motion-gated", () => {
    // #607: the dictating level meter is the only thing that moves, inside prefers-reduced-motion: no-preference.
    expect(css.match(/\b(?:transition|animation)\s*:/g)).toHaveLength(1);
    expect(block(css, "@media (prefers-reduced-motion: no-preference) {")).toMatch(/^\s*\.v-level i \{ transition: transform var\(--dur-1\)/);
    expect(still).not.toMatch(/\b(?:transition|animation)\s*:/);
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

// #521: the rest of E10 (states 1 to 6, CM-3's controls, CM-5 to CM-8, Simple) in the same sheet, same rules.
describe("@inspa/kit composer, focused and the rest of E10 (#521)", () => {
  it("CM-1 / CM-3 focused: the capsule grows upward around a 720 px box; six lines of 13/19 and then it scrolls", () => {
    const open = rule(".v-comp--open");
    expect(decl(open, "height")).toBe("auto");
    // Grows upward only: the tools sit on the bottom edge, which never moves.
    expect(decl(open, "align-items")).toBe("flex-end");
    expect(decl(rule(".v-comp--open > :is(.v-ib, .v-div)"), "margin-bottom")).toBe("6px");
    const box = rule(".v-cbox");
    expect(decl(box, "width")).toBe("720px");
    expect(decl(box, "max-width")).toBe("100%");
    expect(decl(box, "padding")).toBe("8px 6px 6px 10px");
    // Inside the capsule's 14 px radius and 6 px padding (E10's .v-x-box).
    expect(decl(box, "border-radius")).toBe("10px");
    expect(decl(box, "background")).toBe("var(--paper)");
    expect(decl(box, "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
    expect(decl(rule(".v-cbox--mini"), "width")).toBe("320px");
    expect(decl(rule(".v-cbox--mini"), "box-shadow")).toBe("var(--sh-2)");
    const text = rule(".v-ctext");
    expect(decl(text, "font")).toBe("var(--fw-regular) var(--fs-ui) / 19px var(--sans)");
    expect(decl(text, "min-height")).toBe("28px");
    // Six lines of the field plus its 2 px top and bottom padding; chips hang from the first line.
    expect(decl(text, "max-height")).toBe(`${6 * 19 + 4}px`);
    expect(decl(text, "align-items")).toBe("flex-start");
    expect(decl(text, "overflow-y")).toBe("auto");
    const area = rule(".v-ctext textarea");
    expect(decl(area, "max-height")).toBe(`${6 * 19}px`);
    expect(decl(area, "overflow-y")).toBe("auto");
    expect(decl(area, "padding")).toBe("2px 0");
    expect(decl(area, "box-sizing")).toBe("content-box");
    expect(decl(area, "resize")).toBe("none");
    expect(decl(area, "background")).toBe("transparent");
    expect(decl(rule(".v-ctext textarea::placeholder"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-ctext .v-heard"), "color")).toBe("var(--muted)");
    // Growth is layout: nothing animates a width or height (only the #607 level meter's bars move, checked above).
    expect(still).not.toMatch(/transition/);
  });

  it("CM-3 control row: 28 px tools, a spacer, the key hint muted at 11 px; tools hover and press in place", () => {
    const ctl = rule(".v-cctl");
    expect(decl(ctl, "display")).toBe("flex");
    expect(decl(ctl, "gap")).toBe("4px");
    expect(decl(rule(".v-csp"), "flex")).toBe("1");
    const ib = rule(".v-cib");
    expect(decl(ib, "width")).toBe("28px");
    expect(decl(ib, "height")).toBe("28px");
    expect(decl(ib, "border-radius")).toBe("7px");
    expect(decl(ib, "color")).toBe("var(--ink-2)");
    expect(decl(rule(".v-cib:hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".v-cib:active"), "background")).toBe("var(--fill-on)");
    expect(decl(rule(".v-cib--on"), "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
    expect(decl(rule(".v-cib:focus-visible"), "box-shadow")).toBe("var(--focus-ring)");
    const hint = rule(".v-chint");
    expect(decl(hint, "color")).toBe("var(--muted)");
    expect(decl(hint, "font")).toBe("var(--fw-regular) var(--fs-label) / 1 var(--sans)");
    expect(decl(hint, "white-space")).toBe("nowrap");
  });

  it("CM-1 other states: drop is a dashed --sel ring, offline a muted note, no agent an inline ink action", () => {
    expect(decl(rule(".v-comp--drop"), "outline")).toBe("1.5px dashed var(--sel)");
    expect(decl(rule(".v-cdrop"), "color")).toBe("var(--sel-text)");
    expect(decl(rule(".v-cnote"), "color")).toBe("var(--muted)");
    // CM-10 queued offline: held, not ready (no ink), not off (still takes a click), the kit ring on focus.
    const queued = rule(".v-send--queued");
    expect(decl(queued, "background")).toBe("var(--fill)");
    expect(decl(queued, "color")).toBe("var(--ink-2)");
    expect(decl(queued, "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
    expect(decl(queued, "pointer-events")).toBeUndefined();
    expect(decl(rule(".v-send.v-send--queued:is(:hover, :active)"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".v-send--queued:focus-visible"), "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong), var(--focus-ring)");
    // (0,3,0) like the ready hover and after it in the file, so a hovered queued send never turns ink-2.
    expect(css.indexOf(".v-send.v-send--queued:is(:hover")).toBeGreaterThan(css.indexOf(".v-send:not(.v-send--off"));
    const act = rule(".v-in .v-cact");
    expect(decl(act, "height")).toBe("24px");
    expect(decl(act, "background")).toBe("var(--ink)");
    expect(decl(act, "color")).toBe("var(--on-ink)");
    expect(decl(rule(".v-in .v-cact:is(:hover, :active)"), "background")).toBe("var(--ink-2)");
    expect(decl(rule(".v-in .v-cact:focus-visible"), "box-shadow")).toBe("var(--focus-ring)");
  });

  it("CM-7 / CM-8 / CM-3e .v-mod: 26 px at 6 px radius, paper with a line-strong inset, mono 600 11 in ink-2", () => {
    const mod = rule(".v-mod");
    expect(decl(mod, "height")).toBe("26px");
    expect(decl(mod, "border-radius")).toBe("6px");
    expect(decl(mod, "padding")).toBe("0 7px");
    expect(decl(mod, "background")).toBe("var(--paper)");
    expect(decl(mod, "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
    expect(decl(mod, "font")).toBe("var(--fw-semibold) var(--fs-label) / 1 var(--mono)");
    expect(decl(mod, "color")).toBe("var(--ink-2)");
    expect(decl(rule(".v-mod:hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".v-mod:active"), "background")).toBe("var(--fill-on)");
    const on = rule(".v-mod--on");
    expect(decl(on, "background")).toBe("var(--ink)");
    expect(decl(on, "color")).toBe("var(--on-ink)");
    expect(decl(on, "box-shadow")).toBe("none");
    // ×3 on stays ink under the pointer: its hover comes after the base hover and outranks it.
    expect(decl(rule(".v-mod--on:is(:hover, :active)"), "background")).toBe("var(--ink-2)");
    expect(css.indexOf(".v-mod--on:is(:hover")).toBeGreaterThan(css.indexOf(".v-mod:active"));
    expect(decl(rule(".v-mod--open"), "box-shadow")).toBe("inset 0 0 0 1.5px var(--ink)");
    // Auto (the permission mode's amber state; CM-9's rule chip became this chip on E10).
    const auto = rule(".v-mod--auto");
    expect(decl(auto, "background")).toBe("var(--warn-soft)");
    expect(decl(auto, "color")).toBe("var(--warn-text)");
    expect(decl(rule(".v-mod:focus-visible"), "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong), var(--focus-ring)");
    expect(decl(rule(".v-mod--on:focus-visible"), "box-shadow")).toBe("var(--focus-ring)");
  });

  it("CM-8 agent: the name is plain ink (no spark on text, 29 Nov); the spend row is mono with tabular figures", () => {
    const name = rule(".v-mod--agent b");
    expect(decl(name, "color")).toBe("var(--ink)");
    expect(decl(name, "font")).toBe("var(--fw-semibold) var(--fs-label) / 1 var(--sans)");
    // The spark gradient means an agent is at work: never on text, never clipped into a name.
    expect(css).not.toMatch(/--spark|background-clip|text-fill-color/);
    const spend = rule(".v-spend");
    expect(decl(spend, "font-family")).toBe("var(--mono)");
    expect(decl(spend, "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(spend, "color")).toBe("var(--muted)");
    // On a .v-li row it stays muted whichever of menu.css and composer.css loads last.
    expect(decl(rule(".v-spend.v-li"), "color")).toBe("var(--muted)");
    expect(specificity(".v-spend.v-li")).toEqual([0, 2, 0]);
  });

  it("CM-5 mentions: 20 px grey chips at 4 px radius, fill with a line-strong inset, mono 500 11.5 in ink", () => {
    const m = rule(".v-mention");
    expect(decl(m, "height")).toBe("20px");
    expect(decl(m, "border-radius")).toBe("4px");
    expect(decl(m, "padding")).toBe("0 5px");
    expect(decl(m, "background")).toBe("var(--fill)");
    expect(decl(m, "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
    expect(decl(m, "font")).toBe("var(--fw-medium) 11.5px / 1 var(--mono)");
    expect(decl(m, "color")).toBe("var(--ink)");
    // The @ list is .v-sugg; its group heads carry a right-hand hint ("@file: narrows").
    expect(decl(rule(".v-sugg .v-gh .r"), "margin-left")).toBe("auto");
  });

  it("CM-6 attachments: 30 px at 6 px radius on the fill, a 22 px thumbnail; uploading, failed and marks", () => {
    const a = rule(".v-att");
    expect(decl(a, "height")).toBe("30px");
    expect(decl(a, "border-radius")).toBe("6px");
    expect(decl(a, "padding")).toBe("0 8px 0 4px");
    expect(decl(a, "background")).toBe("var(--fill)");
    expect(decl(a, "color")).toBe("var(--ink-2)");
    expect(decl(a, "text-overflow")).toBe("ellipsis");
    const th = rule(".v-att .th");
    expect(decl(th, "width")).toBe("22px");
    expect(decl(th, "height")).toBe("22px");
    expect(decl(th, "border-radius")).toBe("4px");
    expect(decl(rule(".v-att--up"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-att--fail"), "color")).toBe("var(--danger)");
    expect(decl(rule(".v-att--fail .why"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-att--marks"), "color")).toBe("var(--note-text)");
    expect(decl(rule(".v-att--marks .th"), "background")).toBe("var(--note-soft)");
  });

  it("Simple: a 56 px capsule with 8 px padding, a 40 px input, a 32 px ×3 and a 40 px ink Go, as a modifier", () => {
    const simple = rule(".v-comp--simple");
    expect(decl(simple, "height")).toBe("56px");
    expect(decl(simple, "padding")).toBe("8px");
    expect(decl(rule(".v-comp--simple .v-in"), "height")).toBe("40px");
    expect(decl(rule(".v-comp--simple .v-mod"), "height")).toBe("32px");
    const go = rule(".v-go");
    expect(decl(go, "height")).toBe("40px");
    expect(decl(go, "border-radius")).toBe("9px");
    expect(decl(go, "background")).toBe("var(--ink)");
    expect(decl(go, "color")).toBe("var(--on-ink)");
    expect(decl(rule(".v-go:is(:hover, :active)"), "background")).toBe("var(--ink-2)");
    expect(decl(rule(".v-go:focus-visible"), "box-shadow")).toBe("var(--focus-ring)");
    // One component: Simple only resizes; it sets no colour of its own.
    for (const sel of [".v-comp--simple", ".v-comp--simple .v-in", ".v-comp--simple .v-mod"]) {
      expect(decl(rule(sel), "background"), sel).toBeUndefined();
      expect(decl(rule(sel), "color"), sel).toBeUndefined();
    }
  });

  it("QA on #426: a selected (blue) suggestion row stays blue under the pointer", () => {
    expect(decl(rule(".v-sugg .v-li.v-li--sel"), "background")).toBe("var(--sel-soft)");
    expect(decl(rule(".v-sugg .v-li.v-li--sel:is(:hover, :active)"), "background")).toBe("var(--sel-soft)");
    expect(specificity(".v-sugg .v-li.v-li--sel")).toEqual(specificity(".v-sugg .v-li:hover"));
    expect(css.indexOf(".v-sugg .v-li.v-li--sel {")).toBeGreaterThan(css.indexOf(".v-sugg .v-li:hover"));
    // Every theme and load order is run through the cascade below ("selected" rows).
  });

  it("the new status colours are defined in light, OS dark and .e-dark", () => {
    for (const name of ["--warn-soft", "--warn-text", "--danger", "--note-text", "--note-soft", "--sel"]) {
      expect(css, name).toContain(`var(${name})`);
      expect(names(light), name).toContain(name);
      expect(names(darkMedia), name).toContain(name);
      expect(names(eDark), name).toContain(name);
    }
  });

  for (const [theme, sheet] of Object.entries(themes)) {
    it(`#521 text reads at AA (4.5:1) in ${theme}: box, controls, chips, mentions, attachments, Simple`, () => {
      const aa = (text: string, ...grounds: string[]) =>
        expect(ratio(sheet, text, ...grounds), `${text} on ${grounds.join(" + ")}`).toBeGreaterThanOrEqual(4.5);
      // Focused box: typed text, placeholder and heard words, the key hint and the offline note on paper.
      aa("--ink", "--paper");
      aa("--muted", "--paper");
      // Control tools at rest, hovered, pressed and open.
      aa("--ink-2", "--paper");
      aa("--ink", "--paper", "--fill-hover");
      aa("--ink", "--paper", "--fill-on");
      aa("--ink", "--paper", "--fill");
      // .v-mod at rest, hovered and pressed; on (and on hovered); the agent name; Auto in amber.
      aa("--ink-2", "--paper", "--fill-hover");
      aa("--ink-2", "--paper", "--fill-on");
      // Send, queued offline, at rest and hovered.
      aa("--ink-2", "--paper", "--fill");
      aa("--on-ink", "--ink");
      aa("--on-ink", "--ink-2");
      aa("--warn-text", "--paper", "--warn-soft");
      // Mentions and attachments on the fill: names, uploading, failed and its reason, marks.
      aa("--ink-2", "--paper", "--fill");
      aa("--muted", "--paper", "--fill");
      aa("--danger", "--paper", "--fill");
      aa("--note-text", "--paper", "--fill");
      // Drop to attach, in the input at rest.
      aa("--sel-text", "--paper", "--fill");
      // Agent picker spend row and the @ list's group-head hint, on the floating ground.
      aa("--muted", "--float");
      aa("--ink", "--float", "--fill");
      // A selected suggestion row.
      aa("--ink", "--float", "--sel-soft");
    });
  }
});

// QA on #426: #313 says a component loads menu.css (#418) first and its own sheet after, but nothing enforces it. The
// suggestion rows' hover and press must not depend on that order, so this runs the cascade for `background` over both
// sheets in both orders: each rule that sets it, matched with jsdom (hover and press as attributes, since jsdom never
// hovers), then the highest specificity, then the later rule.
type Spec = [number, number, number];
/** Selector specificity: :is/:not/:has take their most specific argument, :where counts nothing. */
function specificity(sel: string): Spec {
  const s: Spec = [0, 0, 0];
  let i = 0;
  const args = (start: number) => {
    let depth = 1;
    let j = start;
    while (depth) {
      j++;
      if (sel[j] === "(") depth++;
      else if (sel[j] === ")") depth--;
    }
    return [sel.slice(start + 1, j), j + 1] as const;
  };
  while (i < sel.length) {
    const c = sel[i]!;
    if (c === "#") s[0]++;
    else if (c === ".") s[1]++;
    else if (c === "[") {
      s[1]++;
      i = sel.indexOf("]", i);
    } else if (c === ":" && sel[i + 1] === ":") {
      s[2]++;
      i += 2;
      while (i < sel.length && /[\w-]/.test(sel[i + 1]!)) i++;
    } else if (c === ":") {
      const name = sel.slice(i + 1).match(/^[\w-]+/)![0];
      i += name.length + 1;
      if (sel[i] === "(") {
        const [inner, next] = args(i);
        if (["is", "not", "has"].includes(name)) {
          const best = selectors(inner)
            .map((a) => specificity(a.trim().replace(/^[>+~]\s*/, "")))
            .reduce((a, b) => ((a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) >= 0 ? a : b));
          best.forEach((v, k) => (s[k] += v));
        } else if (name !== "where") s[1]++;
        i = next;
        continue;
      }
      s[1]++;
      continue;
    } else if (/[a-z*]/i.test(c) && (i === 0 || /[\s>+~(,]/.test(sel[i - 1]!))) {
      if (c !== "*") s[2]++;
      while (i < sel.length && /[\w-]/.test(sel[i + 1]!)) i++;
    }
    if (c === "." || c === "#") while (i < sel.length && /[\w-]/.test(sel[i + 1]!)) i++;
    i++;
  }
  return s;
}
type Css = { sel: string; background: string; darkOnly: boolean };
/** Every rule that sets background, in source order, with whether it sits in the OS-dark media block. */
function backgrounds(src: string, darkOnly = false): Css[] {
  const out: Css[] = [];
  let depth = 0;
  let start = 0;
  let open = 0;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === "{" && depth++ === 0) open = i;
    else if (src[i] === "}" && --depth === 0) {
      const head = src.slice(start, open).trim().replace(/\s+/g, " ");
      const body = src.slice(open + 1, i);
      if (head === "@media (prefers-color-scheme: dark)") out.push(...backgrounds(body, true));
      else if (head.startsWith("@media (prefers-reduced-motion")) out.push(...backgrounds(body, darkOnly));
      else if (!head.startsWith("@")) {
        const bg = decl(body, "background");
        if (bg) for (const sel of selectors(head)) out.push({ sel, background: bg, darkOnly });
      }
      start = i + 1;
    } else if (src[i] === ";" && depth === 0) start = i + 1;
  }
  return out;
}
/** A selector list split at its top-level commas. */
function selectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let j = 0; j < list.length; j++) {
    if ("([".includes(list[j]!)) depth++;
    else if (")]".includes(list[j]!)) depth--;
    else if (list[j] === "," && depth === 0) {
      out.push(list.slice(from, j).trim());
      from = j + 1;
    }
  }
  return [...out, list.slice(from).trim()];
}
const menuCss = strip(readFileSync(join(kit, "menu.css"), "utf8"));
const states = { rest: [], hover: ["hover"], pressed: ["hover", "active"] } as const;
const scenes = {
  light: { html: "", wrap: "", os: false },
  "dark (OS)": { html: "", wrap: "", os: true },
  "[data-theme=dark]": { html: 'data-theme="dark"', wrap: "", os: false },
  ".e-dark": { html: "", wrap: "e-dark", os: false },
  // #607: Neutral light pins data-theme="light", so the OS-dark rules must not reach it even on a dark OS.
  "Neutral light (dark OS)": { html: 'data-theme="light" data-canvas="neutral"', wrap: "", os: true },
} as const;
/** The background token the cascade gives a suggestion row, with these sheets in this order. */
function rowBackground(
  sheets: string[],
  scene: keyof typeof scenes,
  row: string,
  state: keyof typeof states,
  list = '<div class="v-sugg" role="listbox">',
): string {
  const { html, wrap, os } = scenes[scene];
  const flags = states[state].map((f) => ` data-t-${f}`).join("");
  const dom = new JSDOM(`<!doctype html><html ${html}><body><div class="${wrap}">${list}${row.replace(">", `${flags}>`)}</div></div></body></html>`);
  const el = dom.window.document.querySelector(".v-li")!;
  let best: { spec: Spec; order: number; background: string } = { spec: [-1, 0, 0], order: -1, background: "" };
  let order = 0;
  for (const r of sheets.flatMap((s) => backgrounds(s))) {
    order++;
    if (r.darkOnly && !os) continue;
    const probe = r.sel.replace(/:hover\b/g, "[data-t-hover]").replace(/:active\b/g, "[data-t-active]");
    if (!el.matches(probe)) continue;
    const spec = specificity(r.sel);
    const cmp = spec[0] - best.spec[0] || spec[1] - best.spec[1] || spec[2] - best.spec[2];
    if (cmp > 0 || (cmp === 0 && order > best.order)) best = { spec, order, background: r.background };
  }
  return best.background;
}

describe("@inspa/kit composer suggestions with menu.css (#420, QA on #426)", () => {
  it("measures specificity the way the cascade does", () => {
    expect(specificity('.v-sugg .v-li:is(.v-li--on, [aria-selected="true"])')).toEqual([0, 3, 0]);
    expect(specificity(':is(button, a, [role^="menuitem"], [role="option"]).v-li:active')).toEqual([0, 3, 0]);
    expect(specificity(':root:not([data-theme="light"]) .v-sugg .v-li:is(.v-li--on, [aria-selected="true"]):hover')).toEqual([0, 6, 0]);
    expect(specificity("button.v-li")).toEqual([0, 1, 1]);
    expect(specificity(":where(.a, .b) .c")).toEqual([0, 1, 0]);
  });

  const rows = {
    "button[role=option]": '<button class="v-li" role="option" type="button">Make component</button>',
    "div[role=option]": '<div class="v-li" role="option">Make component</div>',
    "highlighted button": '<button class="v-li v-li--on" role="option" type="button">Make overdue rows impossible to miss</button>',
    "highlighted div[role=option]": '<div class="v-li v-li--on" role="option">Make overdue rows impossible to miss</div>',
    "aria-selected div[role=option]": '<div class="v-li" role="option" aria-selected="true">Make overdue rows impossible to miss</div>',
    // #521: the @ list's picked row is .v-li--sel and aria-selected, and stays blue in every state and theme.
    "selected div[role=option]": '<div class="v-li v-li--sel" role="option" aria-selected="true">danger-soft</div>',
    "selected button": '<button class="v-li v-li--sel" role="option" type="button">danger-soft</button>',
  } as const;
  const expected = (scene: keyof typeof scenes, highlighted: boolean, state: keyof typeof states, selected = false) => {
    if (selected) return "var(--sel-soft)";
    if (state === "pressed") return "var(--fill-on)";
    if (!highlighted) return state === "hover" ? "var(--fill-hover)" : "transparent";
    if (scene === "light" || scene.startsWith("Neutral")) return state === "hover" ? "var(--fill-hover)" : "var(--fill)";
    return state === "hover" ? "var(--fill-on)" : "var(--fill-hover)";
  };
  for (const scene of Object.keys(scenes) as (keyof typeof scenes)[]) {
    it(`hover and press give the same fill whichever sheet loads last, in ${scene}`, () => {
      for (const [name, row] of Object.entries(rows)) {
        const highlighted = name.startsWith("highlighted") || name.startsWith("aria-selected");
        const selected = name.startsWith("selected");
        for (const state of Object.keys(states) as (keyof typeof states)[]) {
          const menuFirst = rowBackground([menuCss, css], scene, row, state);
          const composerFirst = rowBackground([css, menuCss], scene, row, state);
          expect.soft(menuFirst, `${name} ${state}, composer.css last`).toBe(expected(scene, highlighted, state, selected));
          expect.soft(composerFirst, `${name} ${state}, menu.css last`).toBe(expected(scene, highlighted, state, selected));
        }
      }
    });
  }
});

// #607: CM-3a to CM-3d (the + menu, / commands and skills, the @ list, the permission mode) and E10 state 7, dictating.
describe("@inspa/kit composer input menus and dictation (#607)", () => {
  const neutral = block(strip(readFileSync(join(kit, "tokens-neutral.css"), "utf8")), ".e-neutral {");
  // The two editor themes (29 Nov), with dark in each of its sheets.
  const both = { "Neutral light": neutral, "dark (OS)": darkMedia, ".e-dark": eDark } as const;

  it("CM-3 menus: a 320 px .v-menu rising from the composer's bottom-left corner on the popover motion; 28 px rows", () => {
    const m = rule(".v-cmenu.v-menu");
    expect(decl(m, "width")).toBe("320px");
    expect(decl(m, "transform-origin")).toBe("bottom left");
    // menu.css owns the motion (transform and opacity in --dur-1, exit curve, reduced motion at once); the start and
    // end pose here adds a 4 px rise, so it still only moves transform and opacity.
    const pose = rule(".v-cmenu.v-menu:is([data-starting-style], [data-ending-style])");
    expect(decl(pose, "transform")).toBe("translateY(4px) scale(0.97)");
    expect(pose.split(";").filter((d) => d.trim())).toHaveLength(1);
    expect(menuCss).toMatch(/\.v-menu \{ transition: transform var\(--dur-1\) var\(--ease-out\), opacity var\(--dur-1\) var\(--ease-out\); \}/);
    expect(menuCss).toMatch(/\.v-menu\[data-ending-style\] \{ transition: transform var\(--dur-1\) var\(--ease-exit\)/);
    // Rows are menu.css's --row (28 px): nothing here sets a one-line row's height.
    expect(light).toMatch(/--row: 28px;/);
    for (const [sel, body] of top) if (/^\.v-cmenu \.v-li(?:$|:)/.test(sel)) expect(decl(body, "height"), sel).toBeUndefined();
    expect(decl(rule(".v-cmenu.v-menu .v-gh"), "padding")).toBe("6px 8px 2px");
    expect(decl(rule(".v-cmenu.v-menu .v-gh:first-child"), "padding-top")).toBe("4px");
    // Each outranks the menu.css rule it overrides, so width, origin, pose and head padding hold whichever sheet loads last.
    const beats = (mine: string, theirs: string) => {
      const [a, b] = [specificity(mine), specificity(theirs)];
      return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
    };
    expect(menuCss).toContain(".v-menu:is([data-starting-style], [data-ending-style]) {");
    expect(menuCss).toContain(".v-menu .v-gh { padding: 6px 8px 2px; }");
    expect(beats(".v-cmenu.v-menu", ".v-menu")).toBeGreaterThan(0);
    expect(beats(".v-cmenu.v-menu:is([data-starting-style], [data-ending-style])", ".v-menu:is([data-starting-style], [data-ending-style])")).toBeGreaterThan(
      0,
    );
    expect(beats(".v-cmenu.v-menu .v-gh", ".v-menu .v-gh")).toBeGreaterThan(0);
    expect(beats(".v-cmenu.v-menu .v-gh:first-child", ".v-menu .v-gh")).toBeGreaterThan(0);
  });

  it("CM-3a + menu: 14 px ink-2 icons, keys in mono on the right (.k2), MCP rows with a muted detail", () => {
    const mi = rule(".v-mi");
    expect(decl(mi, "width")).toBe("14px");
    expect(decl(mi, "height")).toBe("14px");
    expect(decl(mi, "color")).toBe("var(--ink-2)");
    expect(menuCss).toMatch(/\.v-li \.k2 \{[^}]*margin-left: auto;[^}]*font: var\(--fw-regular\) var\(--fs-label\) var\(--mono\);/);
    expect(menuCss).toMatch(/\.v-li \.r \{ margin-left: auto;[^}]*color: var\(--muted\);/);
  });

  it("CM-3b / commands and skills: mono command, one-line muted description; the picked skill chip", () => {
    const cmd = rule(".v-cmd");
    expect(decl(cmd, "font")).toBe("var(--fw-medium) 11.5px / 1 var(--mono)");
    expect(decl(cmd, "color")).toBe("var(--ink)");
    const desc = rule(".v-desc");
    expect(decl(desc, "color")).toBe("var(--muted)");
    expect(decl(desc, "white-space")).toBe("nowrap");
    expect(decl(desc, "text-overflow")).toBe("ellipsis");
    expect(decl(desc, "font")).toBe("var(--fw-regular) 11.5px / 16px var(--sans)");
    // .v-skill: the .v-mention geometry, distinct in weight, ground and hairline.
    const skill = rule(".v-skill");
    const mention = rule(".v-mention");
    for (const p of ["height", "padding", "border-radius", "display", "align-items"]) expect(decl(skill, p), p).toBe(decl(mention, p));
    expect(decl(skill, "height")).toBe("20px");
    expect(decl(skill, "border-radius")).toBe("4px");
    expect(decl(skill, "font")).toBe("var(--fw-semibold) 11.5px / 1 var(--mono)");
    expect(decl(skill, "background")).toBe("var(--paper)");
    expect(decl(skill, "box-shadow")).toBe("inset 0 0 0 1px var(--ink-2)");
    expect(decl(skill, "background")).not.toBe(decl(mention, "background"));
    expect(decl(skill, "box-shadow")).not.toBe(decl(mention, "box-shadow"));
  });

  it("CM-3c @ list: type tag muted 11 on the right, the ◇ glyph in --component, the @file: filter as a chip", () => {
    const kind = rule(".v-kind");
    expect(decl(kind, "margin-left")).toBe("auto");
    expect(decl(kind, "color")).toBe("var(--muted)");
    expect(decl(kind, "font")).toBe("var(--fw-regular) var(--fs-label) / 1 var(--sans)");
    expect(light).toMatch(/--fs-label: 11px;/);
    expect(decl(rule(".v-glyph"), "color")).toBe("var(--component)");
    expect(decl(rule(".v-glyph"), "width")).toBe("14px");
    const f = rule(".v-cfilter");
    expect(decl(f, "height")).toBe("20px");
    expect(decl(f, "border-radius")).toBe("4px");
    expect(decl(f, "font")).toBe("var(--fw-medium) 11.5px / 1 var(--mono)");
    expect(decl(f, "color")).toBe("var(--sel-text)");
    expect(decl(f, "background")).toBe("var(--sel-soft)");
  });

  it("CM-3d permission mode: two-line rows (6 / 8 px, name over description), Auto in the .v-mod--auto amber, a footnote", () => {
    const two = rule(".v-cmenu .v-li.v-two");
    expect(decl(two, "height")).toBe("auto");
    expect(decl(two, "padding")).toBe("6px 8px");
    expect(decl(two, "align-items")).toBe("flex-start");
    expect(decl(two, "white-space")).toBe("normal");
    // (0,3,0): beats menu.css's .v-li height (0,1,0) and .v-li:has(> .v-tn) (0,2,0) whatever the load order.
    expect(specificity(".v-cmenu .v-li.v-two")).toEqual([0, 3, 0]);
    const ot = rule(".v-two .v-ot");
    expect(decl(ot, "flex-direction")).toBe("column");
    expect(decl(ot, "gap")).toBe("1px");
    expect(decl(rule(".v-two .v-ot b"), "font-weight")).toBe("var(--fw-semibold)");
    expect(decl(rule(".v-two .v-desc"), "white-space")).toBe("normal");
    expect(decl(rule(".v-two--auto .v-ot b"), "color")).toBe(decl(rule(".v-mod--auto"), "color"));
    expect(decl(rule(".v-ck"), "margin-left")).toBe("auto");
    expect(decl(rule(".v-ck"), "width")).toBe("14px");
    const note = rule(".v-mnote");
    expect(decl(note, "padding")).toBe("4px 8px 6px");
    expect(decl(note, "color")).toBe("var(--muted)");
    expect(decl(note, "font")).toBe("var(--fw-regular) 11.5px / 16px var(--sans)");
  });

  it("state 7 dictating: the live mic is --on-danger on --danger; --level (0..1) drives six bars up to 16 px", () => {
    const live = rule(".v-cib.v-cib--live, .v-cib.v-cib--live:is(:hover, :active)");
    expect(decl(live, "background")).toBe("var(--danger)");
    expect(decl(live, "color")).toBe("var(--on-danger)");
    // (0,2,0) and up: beats .v-cib:hover, .v-cib--on and .v-cib:active, so the live state never flickers.
    expect(specificity(".v-cib.v-cib--live")).toEqual([0, 2, 0]);
    const meter = rule(".v-level");
    expect(decl(meter, "--v-level")).toBe("var(--level, 0)");
    expect(decl(meter, "height")).toBe("16px");
    const bar = rule(".v-level i");
    expect(decl(bar, "width")).toBe("2px");
    expect(decl(bar, "background")).toBe("var(--danger)");
    // Each bar is 16 px and scales, never animating height (docs/polish.md): evaluate its drawn height for a level.
    expect(decl(bar, "height")).toBe("16px");
    const formula = decl(bar, "transform")!.replace(/^scaleY\((.*)\)$/, "$1");
    const share = (n: number) => {
      for (const [sel, body] of top) {
        const m = sel.match(/^\.v-level i:nth-child\((\d*)n(?: \+ (\d+))?\)$/);
        if (m && (n - Number(m[2] ?? 0)) % Number(m[1]) === 0) return Number(decl(body, "--f"));
      }
      return Number(decl(bar, "--f"));
    };
    const height = (n: number, level: number) =>
      16 *
      Number(
        Function(
          `return ${formula
            .replace(/^calc\((.*)\)$/, "$1")
            .replace("var(--f)", String(share(n)))
            .replace("var(--v-level)", String(level))
            .replace(/px/g, "")}`,
        )(),
      );
    expect([1, 2, 3, 4, 5, 6].map((n) => height(n, 0))).toEqual([2, 2, 2, 2, 2, 2]);
    expect([1, 2, 3, 4, 5, 6].map((n) => height(n, 1))).toEqual([7.25, 12.5, 16, 9.875, 13.375, 6.375]);
    expect(height(3, 0.5)).toBe(9);
    expect(Math.max(...[1, 2, 3, 4, 5, 6].map((n) => height(n, 1)))).toBe(16);
    // Reduced motion: a static half level, and no transition (that is only under no-preference).
    expect(block(css, "@media (prefers-reduced-motion: reduce) {")).toMatch(/\.v-level \{ --v-level: 0\.5; \}/);
    expect(decl(rule(".v-ctext .v-heard"), "color")).toBe("var(--muted)");
  });

  it("--on-danger is defined key for key in tokens.css (light and dark), tokens-dark.css and tokens-neutral.css", () => {
    expect(names(light)).toContain("--on-danger");
    expect(names(darkMedia)).toContain("--on-danger");
    expect(names(eDark)).toContain("--on-danger");
    expect(names(neutral)).toContain("--on-danger");
  });

  it("every token it reads is in tokens.css, and each one the dark block changes is in tokens-dark.css and tokens-neutral.css", () => {
    const used = [...new Set([...css.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!))].filter((n) => !meterVars.has(n));
    for (const name of used) {
      expect(names(light), name).toContain(name);
      if (names(darkMedia).has(name)) {
        expect(names(eDark), name).toContain(name);
        expect(names(neutral), name).toContain(name);
      }
    }
    for (const name of ["--danger", "--on-danger", "--warn-text", "--component", "--sel-text", "--sel-soft", "--sel", "--float"]) {
      expect(used, name).toContain(name);
    }
  });

  it("tokens only: no #hex, no rgb( in composer.css", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\brgba?\(/);
  });

  for (const [theme, sheet] of Object.entries(both)) {
    it(`text reads at AA (4.5:1) in ${theme}: menu rows, descriptions, kinds, Auto amber, filter, skill, live mic`, () => {
      // Rows at rest, highlighted (light --fill, dark --fill-hover) and hovered (dark --fill-on) on the floating ground.
      for (const ground of [["--float"], ["--float", "--fill"], ["--float", "--fill-hover"], ["--float", "--fill-on"]]) {
        // On --fill-on (pressed; dark's hovered highlight) the muted parts step up to ink-2, checked below.
        const texts = ground.includes("--fill-on") ? ["--ink", "--ink-2", "--warn-text"] : ["--ink", "--ink-2", "--muted", "--warn-text"];
        for (const text of texts) {
          expect(ratio(sheet, text, ...ground), `${text} on ${ground.join(" + ")}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      const stepUp = rule('.v-cmenu .v-li:is(:active, :is(.v-li--on, [aria-selected="true"], [data-highlighted]):hover) :is(.v-desc, .v-kind, .k2, .r)');
      expect(decl(stepUp, "color")).toBe("var(--ink-2)");
      // It outranks menu.css's .v-li .k2 / .v-li .r (0,2,0) and .v-desc (0,1,0) whatever the load order.
      expect(
        specificity('.v-cmenu .v-li:is(:active, :is(.v-li--on, [aria-selected="true"], [data-highlighted]):hover) :is(.v-desc, .v-kind, .k2, .r)')[1],
      ).toBeGreaterThan(2);
      expect(ratio(sheet, "--component", "--float")).toBeGreaterThanOrEqual(4.5);
      expect(ratio(sheet, "--ink", "--float", "--sel-soft")).toBeGreaterThanOrEqual(4.5);
      expect(ratio(sheet, "--sel-text", "--float", "--sel-soft")).toBeGreaterThanOrEqual(4.5);
      expect(ratio(sheet, "--ink", "--paper")).toBeGreaterThanOrEqual(4.5);
      expect(ratio(sheet, "--on-danger", "--danger")).toBeGreaterThanOrEqual(4.5);
      // Auto's amber on its .v-mod--auto chip, which the menu row matches.
      expect(ratio(sheet, "--warn-text", "--paper", "--warn-soft")).toBeGreaterThanOrEqual(4.5);
    });
  }

  // Keyboard look in all four menus: the highlighted row is the fill (a step up in dark), a selected row stays blue.
  const menus = {
    "+ menu": ['<div class="v-menu v-cmenu" role="menu">', "menuitem"],
    "/ commands": ['<div class="v-menu v-cmenu" role="listbox">', "option"],
    "@ list": ['<div class="v-menu v-cmenu" role="listbox">', "option"],
    "permission mode": ['<div class="v-menu v-cmenu" role="menu">', "menuitemradio"],
  } as const;
  const expected = (scene: string, kind: string, state: keyof typeof states) => {
    if (kind === "sel") return "var(--sel-soft)";
    if (state === "pressed") return "var(--fill-on)";
    if (kind === "rest") return state === "hover" ? "var(--fill-hover)" : "transparent";
    if (scene === "light" || scene.startsWith("Neutral")) return state === "hover" ? "var(--fill-hover)" : "var(--fill)";
    return state === "hover" ? "var(--fill-on)" : "var(--fill-hover)";
  };
  for (const scene of Object.keys(scenes) as (keyof typeof scenes)[]) {
    it(`each menu's rows: highlight and selection whichever sheet loads last, in ${scene}`, () => {
      for (const [menu, [list, role]] of Object.entries(menus)) {
        const rowsOf = {
          rest: `<div class="v-li" role="${role}">Row</div>`,
          on: `<div class="v-li v-li--on" role="${role}">Row</div>`,
          aria: `<div class="v-li" role="${role}" aria-selected="true">Row</div>`,
          highlighted: `<div class="v-li" role="${role}" data-highlighted="">Row</div>`,
          two: `<div class="v-li v-two v-li--on" role="${role}">Row</div>`,
          sel: `<div class="v-li v-li--sel" role="${role}" aria-selected="true">Row</div>`,
        };
        for (const [kind, row] of Object.entries(rowsOf)) {
          for (const state of Object.keys(states) as (keyof typeof states)[]) {
            const want = expected(scene, kind, state);
            expect.soft(rowBackground([menuCss, css], scene, row, state, list), `${menu} ${kind} ${state}, composer last`).toBe(want);
            expect.soft(rowBackground([css, menuCss], scene, row, state, list), `${menu} ${kind} ${state}, menu.css last`).toBe(want);
          }
        }
      }
    });
  }
});
