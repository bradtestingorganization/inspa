// Menus and lists (#418, #313): @inspa/kit/menu.css draws the v2 editor's shared menu (.v-menu), its group headers
// (.v-gh), rows (.v-li), state thumbnails (.v-tn) and separators (.v-sep), with the master doc's sizes
// (project/editor2.css; E04 Frames draws the state menu, FR-3), on the inspa tokens only. Rows change fill at once on
// hover and press; only the menu's open and close move (docs/polish.md, "Menus, popovers"), and only without reduced
// motion. Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { block, colour, contrast, dark, decl, eDark, eNeutral, kit, light, over, read, ruleOf, tokenProblems, tokens } from "./css";

const css = read("menu.css");
const rule = ruleOf(css);
const THEMES = { light, dark, ".e-dark": eDark, ".e-neutral": eNeutral };

describe("@inspa/kit menu (#418)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./menu.css"]).toBe("./menu.css");
    expect(pkg.files).toContain("menu.css");
  });

  it("group header: 11 px semibold muted; in a menu 6 8 2 px", () => {
    const g = rule(".v-gh");
    expect(decl(g, "display")).toBe("flex");
    expect(decl(g, "gap")).toBe("6px");
    expect(decl(g, "padding")).toBe("10px 14px 4px");
    expect(decl(g, "font-size")).toBe("var(--fs-label)");
    expect(decl(g, "font-weight")).toBe("var(--fw-semibold)");
    expect(decl(g, "color")).toBe("var(--muted)");
    expect(decl(rule(".v-gh .r"), "margin-left")).toBe("auto");
    expect(decl(rule(".v-menu .v-gh"), "padding")).toBe("6px 8px 2px");
  });

  it("row: 30 px, 8 px padding, 6 px radius, 12 px ink on one line; flush in a menu; a muted mono detail and shortcut slot", () => {
    const li = rule(".v-li");
    expect(decl(li, "height")).toBe("var(--row)");
    expect(tokens).toMatch(/--row:\s*30px;/);
    expect(decl(li, "box-sizing")).toBe("border-box");
    expect(decl(li, "gap")).toBe("8px");
    expect(decl(li, "padding")).toBe("0 8px");
    expect(decl(li, "margin")).toBe("0 6px");
    expect(decl(li, "border-radius")).toBe("var(--r-2)");
    expect(decl(li, "font-size")).toBe("var(--fs-small)");
    expect(decl(li, "color")).toBe("var(--ink)");
    expect(decl(li, "white-space")).toBe("nowrap");
    expect(decl(li, "overflow")).toBe("hidden");
    expect(decl(rule(".v-menu .v-li"), "margin")).toBe("0");
    const r = rule(".v-li .r");
    expect(decl(r, "margin-left")).toBe("auto");
    expect(decl(r, "font")).toBe("var(--fw-regular) var(--fs-label) var(--mono)");
    expect(decl(r, "color")).toBe("var(--muted)");
    const k2 = rule(".v-li .k2");
    expect(decl(k2, "margin-left")).toBe("auto");
    expect(decl(k2, "display")).toBe("inline-flex");
    expect(decl(k2, "gap")).toBe("3px");
    expect(decl(k2, "color")).toBe("var(--muted)");
    expect(decl(k2, "font")).toBe("var(--fw-regular) var(--fs-label) var(--mono)");
    expect(decl(rule(".v-li .q"), "font-style")).toBe("italic");
  });

  it("row states: on is the fill and semibold, sel is blue, dim is muted; hover, highlight and press fill; focus is inset", () => {
    expect(decl(rule(".v-li--on"), "background")).toBe("var(--fill)");
    expect(decl(rule(".v-li--on"), "font-weight")).toBe("var(--fw-semibold)");
    expect(decl(rule(".v-li--sel"), "background")).toBe("var(--sel-soft)");
    expect(decl(rule(".v-li--sel"), "box-shadow")).toBe("inset 0 0 0 1px var(--sel)");
    expect(decl(rule(".v-li--dim"), "color")).toBe("var(--muted)");
    const live = ':is(button, a, [role^="menuitem"], [role="option"]).v-li';
    expect(decl(rule(`${live}:hover, .v-li[data-highlighted]`), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(`${live}:active`), "background")).toBe("var(--fill-on)");
    // Inside the row, so the row above or below never covers it.
    expect(decl(rule(".v-li:focus-visible"), "box-shadow")).toBe("var(--focus-ring-inset)");
    expect(decl(rule(".v-li"), "outline")).toBe("none");
    expect(decl(rule('.v-li:is(:disabled, [aria-disabled="true"], [data-disabled])'), "opacity")).toBe("0.45");
  });

  it("state thumbnail: 44 x 30 on app white with a line-strong ring; loading on the fill; error a danger ring; its row is 38 px", () => {
    const tn = rule(".v-tn");
    expect(decl(tn, "width")).toBe("44px");
    expect(decl(tn, "height")).toBe("30px");
    expect(decl(tn, "flex")).toBe("none");
    expect(decl(tn, "border-radius")).toBe("var(--r-1)");
    expect(tokens).toMatch(/--r-1:\s*4px;/);
    expect(decl(tn, "background")).toBe("var(--white)");
    expect(decl(tn, "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
    expect(decl(rule(".v-tn--loading"), "background")).toBe("var(--fill)");
    expect(decl(rule(".v-tn--err"), "box-shadow")).toBe("inset 0 0 0 1.5px var(--danger)");
    // 30 px thumbnail and 4 px above and below it (E04 draws state rows at 38 px).
    expect(decl(rule(".v-li:has(> .v-tn)"), "height")).toBe("38px");
  });

  it("explore thumbnail ring reads at 3:1 on every row ground, in light, the dark block and .e-dark", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const float = colour(theme, "--float");
      const grounds = {
        menu: float,
        panel: colour(theme, "--paper"),
        current: colour(theme, "--fill"),
        hover: colour(theme, "--fill-hover"),
        press: colour(theme, "--fill-on"),
        selected: over(colour(theme, "--sel-soft"), float),
      };
      for (const [what, ground] of Object.entries(grounds)) {
        expect(contrast(colour(theme, "--ink-2"), ground), `${name} ${what}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("type to filter reads at 4.5:1 in light, the dark block and .e-dark: text and placeholder on the fill, hover and paper", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const c = (t: string) => colour(theme, t);
      const ratios: Record<string, number> = {
        text: contrast(c("--ink"), c("--fill")),
        textFocused: contrast(c("--ink"), c("--paper")),
        placeholder: contrast(c("--muted"), c("--fill")),
        placeholderHover: contrast(c("--muted"), c("--fill-hover")),
        placeholderFocused: contrast(c("--muted"), c("--paper")),
        noMatches: contrast(c("--muted"), c("--float")),
      };
      for (const [what, ratio] of Object.entries(ratios)) expect(ratio, `${name} ${what}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("separator: a 1 px line, 4 px above and below, 6 px in", () => {
    const s = rule(".v-sep");
    expect(decl(s, "height")).toBe("1px");
    expect(decl(s, "margin")).toBe("4px 6px");
    expect(decl(s, "background")).toBe("var(--line)");
    expect(decl(s, "border")).toBe("0");
  });

  it("menu text reads at 4.5:1 in light, the dark block and .e-dark: rows, details and headers, on the ground and on each fill", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const ground = colour(theme, "--float");
      const ratios: Record<string, number> = {
        label: contrast(colour(theme, "--ink"), ground),
        detail: contrast(colour(theme, "--muted"), ground),
        detailOnCurrent: contrast(colour(theme, "--muted"), colour(theme, "--fill")),
        detailOnHover: contrast(colour(theme, "--muted"), colour(theme, "--fill-hover")),
        labelOnPress: contrast(colour(theme, "--ink"), colour(theme, "--fill-on")),
        labelOnSel: contrast(colour(theme, "--ink"), over(colour(theme, "--sel-soft"), ground)),
      };
      for (const [what, ratio] of Object.entries(ratios)) expect(ratio, `${name} ${what}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("uses only the inspa tokens: no literal colour anywhere", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(\s*\d/);
    expect(css).not.toMatch(/(?<![-\w])(?:white|black)(?![-\w])/);
  });

  it("every token it reads is an inspa token, and every one that turns dark turns dark under .e-dark too", () => {
    // --transform-origin is Base UI's, set on the popup from its trigger.
    expect(tokenProblems(css, ["--transform-origin"])).toEqual([]);
  });

  it("motion: the menu scales .97 and fades in 80 ms ease-out, out on the exit curve, only without reduced motion", () => {
    expect(decl(rule(".v-menu:is([data-starting-style], [data-ending-style])"), "opacity")).toBe("0");
    expect(decl(rule(".v-menu:is([data-starting-style], [data-ending-style])"), "transform")).toBe("scale(0.97)");
    expect(decl(rule(".v-menu"), "transform-origin")).toBe("var(--transform-origin, top left)");
    const motion = block(css, "@media (prefers-reduced-motion: no-preference) {");
    const inner = ruleOf(motion);
    expect(decl(inner(".v-menu"), "transition")).toBe("transform var(--dur-1) var(--ease-out), opacity var(--dur-1) var(--ease-out)");
    expect(decl(inner(".v-menu[data-ending-style]"), "transition")).toBe("transform var(--dur-1) var(--ease-exit), opacity var(--dur-1) var(--ease-exit)");
    expect(tokens).toMatch(/--dur-1:\s*80ms;/);
    // Every transition is inside that block, and only transform and opacity move; no keyframes.
    const outside = css.replace(`@media (prefers-reduced-motion: no-preference) {${motion}}`, "");
    expect(outside).not.toMatch(/\b(?:transition|animation)\s*:/);
    for (const t of motion.matchAll(/transition:\s*([^;]+);/g)) {
      for (const part of t[1]!.split(",")) expect(part.trim().split(/\s+/)[0]).toMatch(/^(transform|opacity)$/);
    }
    expect(css).not.toMatch(/@keyframes/);
  });
});
