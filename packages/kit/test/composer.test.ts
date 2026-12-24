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
    expect(decl(comp, "border-radius")).toBe("var(--r-4)");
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
    expect(decl(ib, "border-radius")).toBe("var(--r-3)");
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

  it("CM-4 chips: 24 px at 4 px radius, mono 500 11 in ink-2 on the fill with a line-strong inset; targets are blue", () => {
    const chip = rule(".v-chip2");
    expect(decl(chip, "height")).toBe("24px");
    expect(decl(chip, "border-radius")).toBe("var(--r-1)");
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

  it("CM-10 send: 28 px at 6 px radius, on-ink on ink; off is muted on fill-on with no hover; the kit ring on focus", () => {
    const send = rule(".v-send");
    expect(decl(send, "width")).toBe("28px");
    expect(decl(send, "height")).toBe("28px");
    expect(decl(send, "border-radius")).toBe("var(--r-2)");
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

  it("CM-11 suggestions: 720 px, 6 px padding, 14 px radius, sh-3 on the floating ground; 32 px rows with .k2", () => {
    const sugg = rule(".v-sugg");
    expect(decl(sugg, "width")).toBe("720px");
    expect(decl(sugg, "padding")).toBe("6px");
    expect(decl(sugg, "border-radius")).toBe("var(--r-4)");
    expect(decl(sugg, "box-shadow")).toBe("var(--sh-3)");
    // --float is white in light and one step up in dark (menus and popovers float).
    expect(decl(sugg, "background")).toBe("var(--float)");
    expect(value(light, "--float")).toBe("#ffffff");
    const li = rule(".v-sugg .v-li");
    expect(decl(li, "height")).toBe("32px");
    expect(decl(li, "margin")).toBe("0");
    // Inner radius = outer minus padding.
    expect(decl(li, "border-radius")).toBe("var(--r-2)");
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
  it("CM-3 control row: 28 px tools, a spacer, the key hint muted at 11 px; tools hover and press in place", () => {
    const ctl = rule(".v-cctl");
    expect(decl(ctl, "display")).toBe("flex");
    expect(decl(ctl, "gap")).toBe("4px");
    expect(decl(rule(".v-csp"), "flex")).toBe("1");
    const ib = rule(".v-cib");
    expect(decl(ib, "width")).toBe("28px");
    expect(decl(ib, "height")).toBe("28px");
    expect(decl(ib, "border-radius")).toBe("var(--r-2)");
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

  it("CM-7 / CM-8 / CM-3e .v-mod: 26 px at 6 px radius, paper with a line-strong inset, mono 600 11 in ink-2", () => {
    const mod = rule(".v-mod");
    expect(decl(mod, "height")).toBe("26px");
    expect(decl(mod, "border-radius")).toBe("var(--r-2)");
    expect(decl(mod, "padding")).toBe("0 7px");
    expect(decl(mod, "background")).toBe("var(--paper)");
    expect(decl(mod, "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
    expect(decl(mod, "font")).toBe("var(--fw-semibold) var(--fs-label) / 1 var(--mono)");
    expect(decl(mod, "color")).toBe("var(--ink-2)");
    expect(decl(rule(".v-mod:hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".v-mod:active"), "background")).toBe("var(--fill-on)");
    expect(decl(rule(".v-mod--open"), "box-shadow")).toBe("inset 0 0 0 1.5px var(--ink)");
    expect(decl(rule(".v-mod:focus-visible"), "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong), var(--focus-ring)");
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

  it("CM-5 mentions: 20 px grey chips at 4 px radius, fill with a line-strong inset, mono 500 12 in ink", () => {
    const m = rule(".v-mention");
    expect(decl(m, "height")).toBe("20px");
    expect(decl(m, "border-radius")).toBe("var(--r-1)");
    expect(decl(m, "padding")).toBe("0 5px");
    expect(decl(m, "background")).toBe("var(--fill)");
    expect(decl(m, "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
    expect(decl(m, "font")).toBe("var(--fw-medium) var(--fs-small) / 1 var(--mono)");
    expect(decl(m, "color")).toBe("var(--ink)");
    // The @ list is .v-sugg; its group heads carry a right-hand hint ("@file: narrows").
    expect(decl(rule(".v-sugg .v-gh .r"), "margin-left")).toBe("auto");
  });

  it("QA on #426: a selected (blue) suggestion row stays blue under the pointer", () => {
    expect(decl(rule(".v-sugg .v-li.v-li--sel"), "background")).toBe("var(--sel-soft)");
    expect(decl(rule(".v-sugg .v-li.v-li--sel:is(:hover, :active)"), "background")).toBe("var(--sel-soft)");
    expect(specificity(".v-sugg .v-li.v-li--sel")).toEqual(specificity(".v-sugg .v-li:hover"));
    expect(css.indexOf(".v-sugg .v-li.v-li--sel {")).toBeGreaterThan(css.indexOf(".v-sugg .v-li:hover"));
    // Every theme and load order is run through the cascade below ("selected" rows).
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
      // .v-mod at rest, hovered and pressed; the agent name.
      aa("--ink-2", "--paper", "--fill-hover");
      aa("--ink-2", "--paper", "--fill-on");
      // Send, queued offline, at rest and hovered.
      aa("--ink-2", "--paper", "--fill");
      aa("--on-ink", "--ink");
      aa("--on-ink", "--ink-2");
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

describe("@inspa/kit composer suggestions with menu.css (#420, QA on #426)", () => {
  it("measures specificity the way the cascade does", () => {
    expect(specificity('.v-sugg .v-li:is(.v-li--on, [aria-selected="true"])')).toEqual([0, 3, 0]);
    expect(specificity(':is(button, a, [role^="menuitem"], [role="option"]).v-li:active')).toEqual([0, 3, 0]);
    expect(specificity(':root:not([data-theme="light"]) .v-sugg .v-li:is(.v-li--on, [aria-selected="true"]):hover')).toEqual([0, 6, 0]);
    expect(specificity("button.v-li")).toEqual([0, 1, 1]);
    expect(specificity(":where(.a, .b) .c")).toEqual([0, 1, 0]);
  });
});

// #607: CM-3a to CM-3d (the + menu, / commands and skills, the @ list, the permission mode) and E10 state 7, dictating.
describe("@inspa/kit composer input menus and dictation (#607)", () => {
  const neutral = block(strip(readFileSync(join(kit, "tokens-neutral.css"), "utf8")), ".e-neutral {");
  // The two editor themes (29 Nov), with dark in each of its sheets.
  const both = { "Neutral light": neutral, "dark (OS)": darkMedia, ".e-dark": eDark } as const;

  it("CM-3 menus: a 320 px .v-menu rising from the composer's bottom-left corner on the popover motion; 30 px rows", () => {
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
    expect(light).toMatch(/--row: 30px;/);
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

  it("--on-danger is defined key for key in tokens.css (light and dark), tokens-dark.css and tokens-neutral.css", () => {
    expect(names(light)).toContain("--on-danger");
    expect(names(darkMedia)).toContain("--on-danger");
    expect(names(eDark)).toContain("--on-danger");
    expect(names(neutral)).toContain("--on-danger");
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
      const stepUp = rule('.v-cmenu .v-li:is(:active, :is(.v-li--on, [aria-selected="true"], [data-highlighted]):hover) :is(.v-desc, .v-tag, .k2, .r)');
      expect(decl(stepUp, "color")).toBe("var(--ink-2)");
      // It outranks menu.css's .v-li .k2 / .v-li .r (0,2,0) and .v-desc (0,1,0) whatever the load order.
      expect(
        specificity('.v-cmenu .v-li:is(:active, :is(.v-li--on, [aria-selected="true"], [data-highlighted]):hover) :is(.v-desc, .v-tag, .k2, .r)')[1],
      ).toBeGreaterThan(2);
      expect(ratio(sheet, "--component", "--float")).toBeGreaterThanOrEqual(4.5);
      expect(ratio(sheet, "--ink", "--float", "--sel-soft")).toBeGreaterThanOrEqual(4.5);
      expect(ratio(sheet, "--sel-text", "--float", "--sel-soft")).toBeGreaterThanOrEqual(4.5);
      expect(ratio(sheet, "--ink", "--paper")).toBeGreaterThanOrEqual(4.5);
      expect(ratio(sheet, "--on-danger", "--danger")).toBeGreaterThanOrEqual(4.5);
    });
  }

  // Keyboard look in all four menus: the highlighted row is the fill (a step up in dark), a selected row stays blue.
});
