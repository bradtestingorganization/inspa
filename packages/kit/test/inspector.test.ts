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

    it("SY-5 fold: a header button folds its section to the header, with a 29 px hit target that leaves the layout alone", () => {
      expect(px('.v-sec:has(> .v-sh[aria-expanded="false"]) > :not(.v-sh)', "display")).toBe("none");
      const b = rule("button.v-sh");
      expect(decl(b, "margin")).toBe("-6px -8px");
      expect(decl(b, "padding")).toBe("6px 8px");
      expect(px("button.v-sh:hover", "background")).toBe("var(--fill)");
      expect(px(":is(button.v-scope, button.v-sh, .v-ih :is(a, button).src):focus-visible", "box-shadow")).toBe(ring);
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
  });

  describe("v2 sections, Code tab and contexts (E09 IN-5 to IN-10, IN-12, IN-15; #520)", () => {
    const tgOn = '.v-tg:is([aria-checked="true"], [aria-pressed="true"], [data-checked])';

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

    it("IN-10 folded section: a header with aria-expanded=false hides everything but itself; no new class", () => {
      expect(px('.v-sec:has(> .v-sh[aria-expanded="false"]) > :not(.v-sh)', "display")).toBe("none");
      expect(px("button.v-sh:hover", "background")).toBe("var(--fill)");
      // The editor's base :where(button) rule centres and caps buttons: the header stays on the left, the full width.
      expect(px("button.v-sh", "justify-content")).toBe("flex-start");
      expect(px("button.v-sh", "max-width")).toBe("none");
      expect(css).not.toMatch(/\.v-sec--fold|\.v-fold/);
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
  });

  describe("E00 pieces (#369)", () => {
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
