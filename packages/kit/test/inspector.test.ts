// The inspector (#313): @inspa/kit/inspector.css draws the E09 v2 inspector (#419: frame, header, scope chip, tabs,
// sections, field, Applies to, Used on, token picker; IN-1 to IN-4, IN-11 to IN-14) and keeps the E00 pieces (#369:
// scope chip, token row, "Used on" thumbnails, Behaviour change flag) with the master doc's sizes (project/editor2.css,
// project/editor.css), on the inspa tokens only, readable in light and dark, with the kit focus ring on keyboard focus.
// Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const raw = readFileSync(join(kit, "inspector.css"), "utf8");
const css = strip(raw);
const tokens = strip(readFileSync(join(kit, "tokens.css"), "utf8"));
const tokensDark = strip(readFileSync(join(kit, "tokens-dark.css"), "utf8"));
const islands = readFileSync(join(kit, "islands.css"), "utf8");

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
const noPrefBlock = block(css, "@media (prefers-reduced-motion: no-preference) {");
const noPref = rules(noPrefBlock);
const rule = (sel: string, from = top) => {
  const body = from.get(sel);
  if (body === undefined) throw new Error(`no rule ${sel}`);
  return body;
};
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`))?.[1]?.trim();
const px = (sel: string, prop: string) => decl(rule(sel), prop);

/** A token's value in the light sheet (`:root`) or the dark one (the prefers-color-scheme block). */
const lightSheet = block(tokens, ":root {");
const darkSheet = block(block(tokens, "@media (prefers-color-scheme: dark) {"), ":root {");
function token(name: string, theme: "light" | "dark"): string {
  const sheet = theme === "dark" ? darkSheet : lightSheet;
  const m = sheet.match(new RegExp(`${name}:\\s*([^;]+);`)) ?? lightSheet.match(new RegExp(`${name}:\\s*([^;]+);`));
  if (!m?.[1]) throw new Error(`no ${theme} ${name}`);
  const v = m[1].trim();
  const alias = v.match(/^var\((--[a-z0-9-]+)\)$/)?.[1];
  return alias ? token(alias, theme) : v;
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
/** Text token on a ground token, the ground laid over `under` (the inspector's paper unless said). */
const ratio = (text: string, ground: string, theme: "light" | "dark", under = "--paper") =>
  contrast(parse(token(text, theme)), over(parse(token(ground, theme)), parse(token(under, theme))));

const ring = "var(--focus-ring)";
const ringInset = "var(--focus-ring-inset)";
const on = (s: string) => `${s}:is(.on, [aria-selected="true"], [data-active])`;
const segOn = '.v-iseg > :is(.on, [aria-pressed="true"], [aria-checked="true"], [data-pressed], [data-checked])';
const pickOn = '.v-tokpick .o:is(.on, [aria-selected="true"], [data-selected])';

describe("@inspa/kit inspector (#313)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./inspector.css"]).toBe("./inspector.css");
    expect(pkg.files).toContain("inspector.css");
  });

  describe("v2 (E09, #419)", () => {
    it("IN-1 frame: 296 px (280 to 420), 12 px radius, paper, sh-2, a clipped column with its own type", () => {
      const f = rule(".v-insp");
      expect(decl(f, "width")).toBe("var(--v-insp-w, var(--v-insp-base))");
      expect(decl(f, "--v-insp-base")).toBe("296px");
      expect(decl(f, "min-width")).toBe("280px");
      expect(decl(f, "max-width")).toBe("420px");
      expect(decl(f, "border-radius")).toBe("var(--r-4)");
      expect(tokens).toMatch(/--r-4:\s*12px;/);
      expect(decl(f, "background")).toBe("var(--paper)");
      expect(decl(f, "box-shadow")).toBe("var(--sh-2)");
      expect(decl(f, "display")).toBe("flex");
      expect(decl(f, "flex-direction")).toBe("column");
      expect(decl(f, "overflow")).toBe("hidden");
      expect(decl(f, "color")).toBe("var(--ink)");
      expect(decl(f, "font")).toBe("var(--fw-regular) var(--fs-ui) / var(--lh-ui) var(--sans)");
    });

    it("IN-1 motion: slides 8 px in and fades over 220 ms ease-out, leaves in 140 ms ease-exit, only with motion allowed", () => {
      expect(decl(rule(".v-insp:is([data-hidden], [data-starting-style], [data-ending-style])"), "transform")).toBe("translateX(8px)");
      expect(decl(rule(".v-insp:is([data-hidden], [data-starting-style], [data-ending-style])"), "opacity")).toBe("0");
      expect(decl(rule(".v-insp", noPref), "transition")).toBe("transform var(--dur-3) var(--ease-out), opacity var(--dur-3) var(--ease-out), visibility 0s");
      expect(decl(rule(".v-insp:is([data-hidden], [data-ending-style])", noPref), "transition")).toBe(
        "transform var(--dur-2) var(--ease-exit), opacity var(--dur-2) var(--ease-exit), visibility 0s var(--dur-2)",
      );
      // Nothing else moves: no transition or animation outside the reduced-motion guard, and only transform and opacity.
      expect(css.replace(noPrefBlock, "")).not.toMatch(/\b(?:transition|animation)\s*:/);
      for (const [, body] of noPref) {
        for (const part of (decl(body, "transition") ?? "").split(",")) expect(part.trim()).toMatch(/^(transform|opacity|visibility) /);
      }
      expect(tokens).toMatch(/--dur-3:\s*220ms;/);
    });

    it("IN-2 header: 12/10/10/14 padding; a 13 px 600 title whose name ellipsises; the source in 11 px mono muted", () => {
      expect(px(".v-ih", "padding")).toBe("12px 10px 10px 14px");
      expect(px(".v-ih", "gap")).toBe("4px");
      const t = rule(".v-ih .t");
      expect(decl(t, "font-size")).toBe("var(--fs-ui)");
      expect(tokens).toMatch(/--fs-ui:\s*13px;/);
      expect(decl(t, "font-weight")).toBe("var(--fw-semibold)");
      expect(decl(t, "gap")).toBe("8px");
      // The doc's `span:first-of-type` would pick its own kind icon (<span class="i-dia">); the name is .n or the
      // unclassed span, and everything else on the row (icon, scope chip) keeps its size.
      expect(px(".v-ih .t > *", "flex")).toBe("none");
      const n = rule(".v-ih .t > :is(.n, span:not([class]))");
      expect(decl(n, "flex")).toBe("1 1 auto");
      expect(decl(n, "min-width")).toBe("0");
      expect(decl(n, "overflow")).toBe("hidden");
      expect(decl(n, "text-overflow")).toBe("ellipsis");
      const src = rule(".v-ih .src");
      expect(decl(src, "font")).toBe("var(--fw-regular) var(--fs-label) / 15px var(--mono)");
      expect(decl(src, "color")).toBe("var(--muted)");
      expect(decl(src, "text-overflow")).toBe("ellipsis");
      expect(decl(src, "white-space")).toBe("nowrap");
      expect(px(".v-ih :is(a, button).src:hover", "color")).toBe("var(--ink)");
    });

    it("IN-3 scope chip: a 22 px mono 600 11 px pill, selection text on the selection tint; .e-scope is the same rule", () => {
      const s = rule(".v-scope, .e-scope");
      expect(decl(s, "height")).toBe("22px");
      expect(decl(s, "padding")).toBe("0 8px");
      expect(decl(s, "border-radius")).toBe("var(--r-pill)");
      expect(decl(s, "background")).toBe("var(--sel-soft)");
      expect(decl(s, "color")).toBe("var(--sel-text)");
      expect(decl(s, "font")).toBe("var(--fw-semibold) var(--fs-label) / 1 var(--mono)");
      expect(tokens).toMatch(/--fs-label:\s*11px;/);
      expect(raw).toMatch(/\.e-scope\s+the same part as \.v-scope/);
    });

    it("IN-12 tabs: 32 px, 16 px apart over a --line rule; the current one gets a 2 px ink inset underline", () => {
      const row = rule(".v-tabs");
      expect(decl(row, "gap")).toBe("16px");
      expect(decl(row, "padding")).toBe("0 var(--pad-panel)");
      expect(decl(row, "border-bottom")).toBe("1px solid var(--line)");
      const tab = rule(".v-tabs > *");
      expect(decl(tab, "height")).toBe("32px");
      expect(decl(tab, "color")).toBe("var(--muted)");
      expect(decl(tab, "font")).toBe("var(--fw-regular) var(--fs-small) / 1 var(--sans)");
      const cur = rule(on(".v-tabs > "));
      expect(decl(cur, "box-shadow")).toBe("inset 0 -2px 0 var(--ink)");
      expect(decl(cur, "color")).toBe("var(--ink)");
      expect(decl(cur, "font-weight")).toBe("var(--fw-semibold)");
      expect(px(".v-tabs > :hover", "color")).toBe("var(--ink)");
      // The whole ring: outside the tab (no clipping track around it, 14 px of padding to the frame's edge), and the
      // current tab keeps its underline under the ring.
      expect(px(".v-tabs > :focus-visible", "box-shadow")).toBe(ring);
      expect(px(".v-tabs > :focus-visible", "outline")).toBe("none");
      expect(px(`${on(".v-tabs > ")}:focus-visible`, "box-shadow")).toBe(`inset 0 -2px 0 var(--ink), ${ring}`);
      expect(decl(row, "overflow")).toBeUndefined();
    });

    it("sections: 12 by 14 padding under a --line rule, none right after the tabs or the header; .e-sec is the E00 twin", () => {
      const s = rule(".v-sec");
      expect(decl(s, "padding")).toBe("12px var(--pad-panel)");
      expect(tokens).toMatch(/--pad-panel:\s*14px;/);
      expect(decl(s, "border-top")).toBe("1px solid var(--line)");
      expect(decl(s, "gap")).toBe("8px");
      expect(px(".v-tabs + .v-sec, .v-ih + .v-sec", "border-top")).toBe("0");
      const h = rule(".v-sh");
      expect(decl(h, "font-size")).toBe("var(--fs-small)");
      expect(decl(h, "font-weight")).toBe("var(--fw-semibold)");
      expect(px(".v-sh .n", "color")).toBe("var(--muted)");
      expect(px(".v-sh .n", "margin-left")).toBe("auto");
      // Reconciled with islands.css: the same values, and both files say the new shell uses .v-sec / .v-sh.
      expect(islands).toMatch(/\.e-sec\s*\{[^}]*padding:\s*12px var\(--pad-panel\);[^}]*border-top:\s*1px solid var\(--line\)/);
      expect(islands).toMatch(/\.v-sec and \.v-sh in @inspa\/kit\/inspector\.css/);
      expect(raw).toMatch(/The new shell uses these/);
    });

    it("SY-5 fold: a header button folds its section to the header, with a 29 px hit target that leaves the layout alone", () => {
      expect(px('.v-sec:has(> .v-sh[aria-expanded="false"]) > :not(.v-sh)', "display")).toBe("none");
      const b = rule("button.v-sh");
      expect(decl(b, "margin")).toBe("-6px -8px");
      expect(decl(b, "padding")).toBe("6px 8px");
      expect(px("button.v-sh:hover", "background")).toBe("var(--fill)");
      expect(px(":is(button.v-scope, button.v-sh, .v-ih :is(a, button).src):focus-visible", "box-shadow")).toBe(ring);
    });

    it("IN-13 field: 28 px, 6 px radius, the fill, 12 px; key, mono token and unit; values ellipsise, the unit stays", () => {
      const f = rule(".v-f");
      expect(decl(f, "height")).toBe("28px");
      expect(decl(f, "border-radius")).toBe("6px");
      expect(decl(f, "background")).toBe("var(--fill)");
      expect(decl(f, "font")).toBe("var(--fw-regular) var(--fs-small) / var(--lh-small) var(--sans)");
      expect(tokens).toMatch(/--fs-small:\s*12px;/);
      expect(decl(f, "padding")).toBe("0 8px");
      expect(decl(f, "gap")).toBe("6px");
      expect(decl(f, "min-width")).toBe("0");
      expect(decl(f, "overflow")).toBe("hidden");
      expect(px(".v-f .k", "color")).toBe("var(--muted)");
      expect(px(".v-f .k", "min-width")).toBe("12px");
      expect(px(".v-f .tk", "font-family")).toBe("var(--mono)");
      expect(px(".v-f .tk", "font-size")).toBe("var(--fs-label)");
      expect(px(".v-f .u", "margin-left")).toBe("auto");
      expect(px(".v-f .u", "color")).toBe("var(--muted)");
      // #369's QA finding: key, swatch and unit never shrink; the value shrinks and ellipsises.
      expect(px(".v-f > *", "flex")).toBe("none");
      const v = rule(".v-f > :is(.tk, .val)");
      expect(decl(v, "flex")).toBe("0 1 auto");
      expect(decl(v, "min-width")).toBe("0");
      expect(decl(v, "text-overflow")).toBe("ellipsis");
      const input = rule(".v-f > :is(input, select)");
      expect(decl(input, "min-width")).toBe("0");
      expect(decl(input, "background")).toBe("transparent");
      expect(decl(input, "font")).toBe("inherit");
      expect(px(":is(label, button).v-f:hover:not(:focus-within, .v-f--focus)", "background")).toBe("var(--fill-hover)");
    });

    it("IN-13 states: focus is paper and the kit ring; warn a 1 px --warn inset, kept inside the ring; mixed is muted", () => {
      const focus = rule(".v-f--focus, .v-f:focus-visible, .v-f:has(> :focus-visible)");
      expect(decl(focus, "background")).toBe("var(--paper)");
      expect(decl(focus, "box-shadow")).toBe(ring);
      expect(decl(focus, "outline")).toBe("none");
      // The doc's literal ring is the token's value, so nothing is lost by using the token (and it follows .e-dark).
      expect(lightSheet).toMatch(/--focus-ring:\s*0 0 0 1px var\(--paper\), 0 0 0 3px var\(--sel\);/);
      expect(px(".v-f--warn", "box-shadow")).toBe("inset 0 0 0 1px var(--warn)");
      expect(px(".v-f--warn .u", "color")).toBe("var(--warn-text)");
      expect(px(".v-f--warn:is(.v-f--focus, :focus-visible, :has(> :focus-visible))", "box-shadow")).toBe(`inset 0 0 0 1px var(--warn), ${ring}`);
      expect(px(".v-f--mixed", "color")).toBe("var(--muted)");
    });

    it("grids and swatch: two, three and four columns 6 px apart; a 14 px swatch with a color-mix hairline", () => {
      expect(px(".v-g2, .v-g3, .v-g4", "gap")).toBe("6px");
      expect(px(".v-g2", "grid-template-columns")).toBe("repeat(2, minmax(0, 1fr))");
      expect(px(".v-g3", "grid-template-columns")).toBe("repeat(3, minmax(0, 1fr))");
      expect(px(".v-g4", "grid-template-columns")).toBe("repeat(4, minmax(0, 1fr))");
      const sw = rule(".v-sw");
      expect(decl(sw, "width")).toBe("14px");
      expect(decl(sw, "height")).toBe("14px");
      expect(decl(sw, "border-radius")).toBe("4px");
      expect(decl(sw, "flex")).toBe("none");
      expect(decl(sw, "box-shadow")).toBe("inset 0 0 0 1px color-mix(in srgb, var(--ink) 15%, transparent)");
    });

    it("IN-4 Applies to: a 2 px fill track, 24 px items at 11.5 px; the current one on paper with sh-1; a mono 10 px count", () => {
      const track = rule(".v-iseg");
      expect(decl(track, "padding")).toBe("2px");
      expect(decl(track, "gap")).toBe("2px");
      expect(decl(track, "background")).toBe("var(--fill)");
      expect(decl(track, "border-radius")).toBe("6px");
      const item = rule(".v-iseg > *");
      expect(decl(item, "height")).toBe("24px");
      expect(decl(item, "font")).toBe("var(--fw-regular) 11.5px / 1 var(--sans)");
      expect(decl(item, "color")).toBe("var(--muted)");
      expect(decl(item, "border-radius")).toBe("4px");
      expect(decl(item, "flex")).toBe("1 1 0");
      const cur = rule(segOn);
      expect(decl(cur, "background")).toBe("var(--paper)");
      expect(decl(cur, "box-shadow")).toBe("var(--sh-1)");
      expect(decl(cur, "color")).toBe("var(--ink)");
      expect(decl(cur, "font-weight")).toBe("var(--fw-semibold)");
      expect(px(".v-iseg .c", "font")).toBe("var(--fw-regular) 10px / 1 var(--mono)");
      expect(px(".v-iseg .c", "color")).toBe("var(--muted)");
      // Hover inks the label in the same frame and adds no fill: in dark the current segment's paper is below the
      // track's fill, so a hover fill would look more selected than the selection. Declared before the current state.
      expect(px(".v-iseg > :hover", "color")).toBe("var(--ink)");
      expect(px(".v-iseg > :hover", "background")).toBeUndefined();
      expect(css.indexOf(".v-iseg > :hover")).toBeLessThan(css.indexOf(`${segOn} {`));
      // Inside the 2 px track the ring is drawn inward, so a neighbour never covers it.
      expect(px(".v-iseg > :focus-visible", "box-shadow")).toBe(ringInset);
      expect(px(`${segOn}:focus-visible`, "box-shadow")).toBe(`${ringInset}, var(--sh-1)`);
    });

    it("IN-11 Used on: 40 x 28 --white thumbnails with a --line-strong ring; a hit 1.5 px --note; +n mono on the fill", () => {
      expect(px(".v-blast, .e-blast", "gap")).toBe("4px");
      expect(px(".v-blast, .e-blast", "flex-wrap")).toBe("wrap");
      const th = rule(".v-blast > *, .e-blast > *");
      expect(decl(th, "width")).toBe("40px");
      expect(decl(th, "height")).toBe("28px");
      expect(decl(th, "border-radius")).toBe("var(--r-1)");
      expect(tokens).toMatch(/--r-1:\s*3px;/);
      expect(decl(th, "background")).toBe("var(--white)");
      expect(decl(th, "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
      expect(px(":is(.v-blast, .e-blast) > :is(.hit, [data-hit])", "box-shadow")).toBe("inset 0 0 0 1.5px var(--note)");
      const more = rule(":is(.v-blast, .e-blast) > .more");
      expect(decl(more, "background")).toBe("var(--fill)");
      expect(decl(more, "box-shadow")).toBe("none");
      expect(decl(more, "font")).toBe("var(--fw-semibold) 10px / 1 var(--mono)");
      expect(decl(more, "color")).toBe("var(--muted)");
      expect(px(":is(.v-blast, .e-blast) > :is(button, a):focus-visible", "box-shadow")).toBe(`inset 0 0 0 1px var(--line-strong), ${ring}`);
      expect(px(":is(.v-blast, .e-blast) > :is(button, a):is(.hit, [data-hit]):focus-visible", "box-shadow")).toBe(`inset 0 0 0 1.5px var(--note), ${ring}`);
      expect(raw).toMatch(/\.e-blast\s+the same part as \.v-blast/);
      // --white is the one colour dark leaves alone: the thumbnails stand for the user's app.
      expect(darkSheet).not.toMatch(/--white:/);
      expect(tokensDark).not.toMatch(/--white:/);
    });

    it("IN-14 token picker: a floating surface; search, group header, 30 px options of swatch, name and value", () => {
      const p = rule(".v-tokpick");
      expect(decl(p, "background")).toBe("var(--float)");
      expect(decl(p, "box-shadow")).toBe("var(--sh-3)");
      expect(decl(p, "border-radius")).toBe("var(--r-4)");
      expect(decl(p, "padding")).toBe("8px");
      expect(decl(p, "flex-direction")).toBe("column");
      const q = rule(".v-tokpick .q");
      expect(decl(q, "height")).toBe("30px");
      expect(decl(q, "background")).toBe("var(--fill)");
      expect(decl(q, "margin")).toBe("0 0 6px");
      expect(px(".v-tokpick .q > input::placeholder", "color")).toBe("var(--muted)");
      expect(px(".v-tokpick .gh", "color")).toBe("var(--muted)");
      expect(px(".v-tokpick .gh", "padding")).toBe("4px 8px");
      const o = rule(".v-tokpick .o");
      expect(decl(o, "height")).toBe("30px");
      expect(decl(o, "gap")).toBe("8px");
      expect(decl(o, "border-radius")).toBe("6px");
      expect(decl(o, "overflow")).toBe("hidden");
      expect(px(".v-tokpick .o > .r", "margin-left")).toBe("auto");
      expect(px(".v-tokpick .o > .r", "color")).toBe("var(--muted)");
      expect(px(".v-tokpick .o > .r", "font")).toBe("var(--fw-regular) 10.5px / 1 var(--mono)");
      expect(px(".v-tokpick .o.dim", "color")).toBe("var(--muted)");
      expect(px(".v-tokpick .sep", "background")).toBe("var(--line)");
      expect(px(".v-tokpick .sep", "height")).toBe("1px");
      // No E12 surface defined here: that's #418's. A .v-li row may only be placed in a section (#520), not drawn.
      expect(css.replace(".v-sec > .v-li {", "")).not.toMatch(/\.v-(?:menu|li|pop|ib)\b/);
    });

    it("IN-14 states: the current token on the fill in 600; hover and the keyboard's highlight on fill-hover; inset ring", () => {
      expect(px(pickOn, "background")).toBe("var(--fill)");
      expect(px(pickOn, "font-weight")).toBe("var(--fw-semibold)");
      expect(px(".v-tokpick .o:is(:hover, [data-highlighted])", "background")).toBe("var(--fill-hover)");
      expect(px(".v-tokpick .o:focus-visible", "box-shadow")).toBe(ringInset);
      expect(px(".v-tokpick .q:has(> :focus-visible)", "box-shadow")).toBe(ring);
    });

    it("IN-14 long names (#369's QA follow-up): the name ellipsises and never pushes the value off", () => {
      expect(px(".v-tokpick .o > *", "flex")).toBe("none");
      const n = rule(".v-tokpick .o > .n");
      expect(decl(n, "flex")).toBe("0 1 auto");
      expect(decl(n, "min-width")).toBe("0");
      expect(decl(n, "overflow")).toBe("hidden");
      expect(decl(n, "text-overflow")).toBe("ellipsis");
      expect(decl(n, "font-family")).toBe("var(--mono)");
      // The same fix on the E00 token row, for a wrapped name.
      const en = rule(".e-token > :not(i, .v)");
      expect(decl(en, "min-width")).toBe("0");
      expect(decl(en, "text-overflow")).toBe("ellipsis");
      expect(px(".e-token .v", "flex")).toBe("none");
      expect(raw).toMatch(/never a bare text node/);
    });
  });

  describe("v2 sections, Code tab and contexts (E09 IN-5 to IN-10, IN-12, IN-15; #520)", () => {
    const tgOn = '.v-tg:is([aria-checked="true"], [aria-pressed="true"], [data-checked])';

    it("IN-6 Layout direction: 24 px icon items with a 14 px icon on the .v-iseg track, the current one on paper", () => {
      const i = rule(".v-iseg--icons > *");
      expect(decl(i, "height")).toBe("24px");
      expect(decl(i, "min-width")).toBe("24px");
      const svg = rule(".v-iseg--icons > * > svg");
      expect(decl(svg, "width")).toBe("14px");
      expect(decl(svg, "height")).toBe("14px");
      // The current item is the track's own: paper and sh-1 (E09's .ico.on).
      expect(px(segOn, "background")).toBe("var(--paper)");
      expect(px(segOn, "box-shadow")).toBe("var(--sh-1)");
    });

    it("IN-5 toggle: the kit Switch's 28 x 16 track and 12 px thumb, pushed right in a 28 px field row; ink when on", () => {
      expect(px(".v-f", "height")).toBe("28px");
      expect(px('.v-f--toggle > :is(.v-tg, [role="switch"])', "margin-left")).toBe("auto");
      const t = rule(".v-tg");
      expect(decl(t, "width")).toBe("28px");
      expect(decl(t, "height")).toBe("16px");
      expect(decl(t, "border-radius")).toBe("var(--r-pill)");
      expect(decl(t, "background")).toBe("var(--line-strong)");
      expect(decl(t, "flex")).toBe("none");
      const th = rule(".v-tg::after");
      expect(decl(th, "width")).toBe("12px");
      expect(decl(th, "height")).toBe("12px");
      expect(decl(th, "background")).toBe("var(--paper)");
      expect(px(tgOn, "background")).toBe("var(--ink)");
      expect(px(`${tgOn}::after`, "right")).toBe("2px");
      // Hover changes the track in the same frame; on the row too, since the row is the hit target.
      expect(px(".v-tg:hover, .v-f--toggle:hover > .v-tg", "background")).toBe("var(--muted)");
      expect(px(`${tgOn}:hover, .v-f--toggle:hover > ${tgOn}`, "background")).toBe("var(--ink-2)");
      // On, the paper thumb stands out on the ink track in both themes.
      for (const theme of ["light", "dark"] as const) expect(ratio("--paper", "--ink", theme), theme).toBeGreaterThanOrEqual(4.5);
    });

    it("IN-5 read-only field: muted, and hovering it keeps the rest fill (no hover)", () => {
      expect(px('.v-f:is(.v-f--ro, [aria-readonly="true"])', "color")).toBe("var(--muted)");
      expect(px(':is(label, button).v-f:is(.v-f--ro, [aria-readonly="true"]):hover', "background")).toBe("var(--fill)");
      expect(px(".v-f", "background")).toBe("var(--fill)");
      // It comes after the field's hover rule at the same specificity, so it wins.
      expect(css.indexOf(":is(label, button).v-f:is(.v-f--ro")).toBeGreaterThan(css.indexOf(":is(label, button).v-f:hover:not("));
    });

    it("IN-5 enum and + variant: the enum's chevron is .u (documented); + variant is a small button in the header's .n", () => {
      expect(raw).toMatch(/an enum is a \.v-f with its value and a "▾" in \.u/);
      const n = rule(".v-sh button.n");
      expect(decl(n, "height")).toBe("20px");
      expect(decl(n, "color")).toBe("var(--muted)");
      expect(decl(n, "background")).toBe("none");
      expect(decl(n, "border")).toBe("0");
      expect(decl(n, "margin")).toBe("-2px -6px -2px auto");
      expect(px(".v-sh button.n:hover", "background")).toBe("var(--fill)");
      expect(px(".v-sh button.n:hover", "color")).toBe("var(--ink)");
      expect(px(".v-sh button.n:active", "background")).toBe("var(--fill-hover)");
    });

    it("IN-9 mixed swatch: 14 px, split on the diagonal from two inline values, beside a muted Mixed field", () => {
      expect(px(".v-sw", "width")).toBe("14px");
      expect(px(".v-sw", "height")).toBe("14px");
      expect(px(".v-sw--mixed", "background")).toBe("linear-gradient(135deg, var(--v-sw-a, var(--fill)) 50%, var(--v-sw-b, var(--fill-on)) 50%)");
      expect(px(".v-f--mixed", "color")).toBe("var(--muted)");
    });

    it("IN-10 folded section: a header with aria-expanded=false hides everything but itself; no new class", () => {
      expect(px('.v-sec:has(> .v-sh[aria-expanded="false"]) > :not(.v-sh)', "display")).toBe("none");
      expect(px("button.v-sh:hover", "background")).toBe("var(--fill)");
      // The editor's base :where(button) rule centres and caps buttons: the header stays on the left, the full width.
      expect(px("button.v-sh", "justify-content")).toBe("flex-start");
      expect(px("button.v-sh", "max-width")).toBe("none");
      expect(css).not.toMatch(/\.v-sec--fold|\.v-fold/);
    });

    it("IN-12 code block: 8 px radius, mono 11/18, 10 x 12 padding, pre-wrap, the panel's 14 px margin, on the code ground", () => {
      const c = rule(".v-code");
      expect(decl(c, "border-radius")).toBe("var(--r-3)");
      expect(tokens).toMatch(/--r-3:\s*8px;/);
      expect(decl(c, "font")).toBe("var(--fw-regular) 11px / 18px var(--mono)");
      expect(decl(c, "padding")).toBe("10px 12px");
      expect(decl(c, "white-space")).toBe("pre-wrap");
      expect(decl(c, "margin")).toBe("0 var(--pad-panel) 12px");
      expect(tokens).toMatch(/--pad-panel:\s*14px;/);
      expect(decl(c, "background")).toBe("var(--code-bg)");
      expect(decl(c, "color")).toBe("var(--code-ink)");
      expect(px(".v-code .p", "color")).toBe("var(--code-comment)");
      expect(px(".v-code .hl", "color")).toBe("var(--code-hl)");
      expect(px(".v-code .a", "color")).toBe("var(--code-add)");
      expect(px(".v-code .r", "color")).toBe("var(--code-del)");
      // The footer row: muted small text, its action in ink with a same-frame hover and the kit ring.
      const f = rule(".v-codefoot");
      expect(decl(f, "color")).toBe("var(--muted)");
      expect(decl(f, "padding")).toBe("0 var(--pad-panel) 12px");
      expect(px(".v-codefoot > :is(button, a)", "color")).toBe("var(--ink)");
      expect(px(".v-codefoot > :is(button, a):hover", "background")).toBe("var(--fill)");
    });

    it("IN-12 every syntax colour reads at 4.5:1 on the code ground in light, OS dark and .e-dark", () => {
      const eDark = block(tokensDark, ".e-dark {");
      const val = (sheet: string, name: string) => sheet.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1]?.trim();
      const sheets = { light: lightSheet, "OS dark": darkSheet, ".e-dark": eDark };
      for (const [theme, sheet] of Object.entries(sheets)) {
        const bg = val(sheet, "--code-bg");
        expect(bg, `${theme} --code-bg`).toBeDefined();
        for (const name of ["--code-ink", "--code-comment", "--code-hl", "--code-add", "--code-del"]) {
          const fg = val(sheet, name);
          expect(fg, `${theme} ${name}`).toBeDefined();
          expect(contrast(parse(fg!), parse(bg!)), `${theme} ${name}`).toBeGreaterThanOrEqual(4.5);
        }
        // The ground is dark in every theme: its ink is the light one.
        expect(lum(parse(bg!))).toBeLessThan(0.02);
      }
      // OS dark and .e-dark agree key for key.
      for (const name of ["--code-bg", "--code-line", "--code-ink", "--code-comment", "--code-hl", "--code-add", "--code-del"]) {
        expect(val(eDark, name), name).toBe(val(darkSheet, name));
      }
    });

    it("IN-15 contexts: provenance and empty lines in muted, a wrapping text field, Links out on the section edge, a button row", () => {
      expect(px(".v-note", "color")).toBe("var(--muted)");
      expect(px(".v-note", "white-space")).toBe("normal");
      const e = rule(".v-insp-empty");
      expect(decl(e, "color")).toBe("var(--muted)");
      expect(decl(e, "text-align")).toBe("center");
      const m = rule(".v-f--multi");
      expect(decl(m, "height")).toBe("auto");
      expect(decl(m, "min-height")).toBe("28px");
      expect(decl(m, "white-space")).toBe("normal");
      // menu.css draws .v-li 8 px in from its box: -8 px puts its text on the section's 14 px edge.
      expect(px(".v-sec > .v-li", "margin")).toBe("0 -8px");
      expect(px(".v-sec > .v-li", "max-width")).toBe("none");
      const a = rule(".v-acts");
      expect(decl(a, "gap")).toBe("6px");
      expect(decl(a, "flex-wrap")).toBe("wrap");
    });

    it("keyboard focus on the new controls is the kit ring; nothing new moves", () => {
      expect(px(":is(.v-tg, .v-sh button.n, .v-codefoot > :is(button, a)):focus-visible", "box-shadow")).toBe(ring);
      expect(px(":is(.v-tg, .v-sh button.n, .v-codefoot > :is(button, a)):focus-visible", "outline")).toBe("none");
      expect(noPref.size).toBe(2);
    });

    it("the swatch inputs and the frame's width are the only custom properties read that aren't tokens", () => {
      const names = new Set([...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]!));
      const local = [...names].filter((n) => !new RegExp(`${n}:`).test(lightSheet));
      // --v-insp-base is the frame's own (SY-5, declared on .v-insp); the dragged width and the swatches fall back.
      expect(local.sort()).toEqual(["--v-insp-base", "--v-insp-w", "--v-sw-a", "--v-sw-b"]);
      expect(decl(rule(".v-insp"), "--v-insp-base")).toBe("296px");
      for (const n of local.filter((x) => x !== "--v-insp-base")) expect(css).toMatch(new RegExp(`var\\(${n}, var\\(--[a-z0-9-]+\\)\\)`));
    });
  });

  describe("E00 pieces (#369)", () => {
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

    it("token row as a button: same-frame hover and press fills, the kit ring on keyboard focus", () => {
      expect(px(":is(button, a).e-token:hover", "background")).toBe("var(--fill-hover)");
      expect(px(":is(button, a).e-token:active", "background")).toBe("var(--fill-on)");
      expect(px(":is(button, a).e-token:focus-visible", "box-shadow")).toBe(ring);
      expect(px(":is(button, a).e-token:focus-visible", "outline")).toBe("none");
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
  });

  describe("tokens and contrast", () => {
    it("muted, scope and warn text reads at 4.5:1 on every ground it sits on, in light and dark", () => {
      for (const theme of ["light", "dark"] as const) {
        // Scope chip; Behaviour change flag.
        expect(ratio("--sel-text", "--sel-soft", theme)).toBeGreaterThanOrEqual(4.5);
        expect(ratio("--warn-text", "--warn-soft", theme)).toBeGreaterThanOrEqual(4.5);
        // Header source, section counts, tabs at rest: on paper.
        expect(ratio("--muted", "--paper", theme)).toBeGreaterThanOrEqual(4.5);
        // Field keys and units, Applies to and +n counts: on the fill; a field hovered.
        expect(ratio("--muted", "--fill", theme)).toBeGreaterThanOrEqual(4.5);
        expect(ratio("--muted", "--fill-hover", theme)).toBeGreaterThanOrEqual(4.5);
        // Applies to: muted on the track, ink on the current segment's paper.
        expect(ratio("--ink", "--paper", theme)).toBeGreaterThanOrEqual(4.5);
        // Off-token unit on a field.
        expect(ratio("--warn-text", "--fill", theme)).toBeGreaterThanOrEqual(4.5);
        // Token picker: header and values on the float, a highlighted option, the current one.
        expect(ratio("--muted", "--float", theme)).toBeGreaterThanOrEqual(4.5);
        expect(ratio("--muted", "--fill-hover", theme, "--float")).toBeGreaterThanOrEqual(4.5);
        expect(ratio("--muted", "--fill", theme, "--float")).toBeGreaterThanOrEqual(4.5);
      }
    });

    it("uses only the inspa tokens: no raw colour in the file", () => {
      expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i);
      for (const m of css.matchAll(/color-mix\(([^)]*\))[^)]*\)/g)) expect(m[0]).toMatch(/^color-mix\(in srgb, var\(--[a-z0-9-]+\) \d+%, transparent\)$/);
    });

    it("every token it reads is defined in tokens.css, and every colour or shadow is redefined under .e-dark", () => {
      // Type, space, shape, motion and --white are the same in both themes (tokens.css says so); everything else is a
      // colour, shadow or ring and must be in @inspa/kit/tokens-dark.css so .e-dark turns it.
      const invariant = /^--(?:fw-|fs-|lh-|sans$|mono$|r-|pad-|control|dur-|ease-|white$)/;
      // --v-insp-base is the frame's own width (SY-5), declared on .v-insp, not a token.
      const used = new Set([...css.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]!).filter((n) => n !== "--v-insp-base"));
      expect(used.size).toBeGreaterThan(20);
      for (const name of used) {
        expect(lightSheet, `${name} is a token`).toMatch(new RegExp(`${name}:`));
        if (!invariant.test(name)) expect(tokensDark, `${name} is redefined under .e-dark`).toMatch(new RegExp(`${name}:`));
      }
    });
  });
});
