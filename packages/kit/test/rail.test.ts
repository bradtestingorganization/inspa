// Rail and panels (#461, #313): @inspa/kit/rail.css draws the v2 rail and the panel it opens as one island (E08
// PN-1, PN-2), the panels' search, filters, list, thumbnails, tree parts and designed states, and the Decisions rows
// (E15 PN-10), with the master doc's sizes (project/editor2.css), on the inspa tokens only. The buttons, badges and
// rows are shell.css's and menu.css's, reused, not forked. Only the panel's open and close move: 220 ms on the motion
// tokens, a crossfade under reduced motion. Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { block, colour, contrast, dark, decl, eDark, eNeutral, kit, light, over, read, ruleOf, rules, tokenProblems, tokens } from "./css";

const css = read("rail.css");
const rule = ruleOf(css);
const menu = ruleOf(read("menu.css"));
const shell = read("shell.css");
const THEMES = { light, dark, ".e-dark": eDark, ".e-neutral": eNeutral };
const px = (v: string | undefined) => {
  const t = v?.match(/^var\((--[\w-]+)\)$/)?.[1];
  const resolved = t ? light.match(new RegExp(`${t}:\\s*([^;]+);`))?.[1] : v;
  return Number(resolved?.match(/^([\d.]+)px$/)?.[1] ?? Number.NaN);
};

describe("@inspa/kit rail and panels (#461)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./rail.css"]).toBe("./rail.css");
    expect(pkg.files).toContain("rail.css");
  });

  it("reuses the kit's rows, buttons and badges instead of forking them", () => {
    for (const sel of [".v-li", ".v-gh", ".v-sep", ".v-ib", ".v-count", ".v-li--on", ".v-li--sel"]) {
      expect(rules(css).has(sel), sel).toBe(false);
    }
    expect(decl(menu(".v-li .q"), "font-style")).toBe("italic");
    expect(decl(menu(".v-li .q"), "color")).toBe("var(--muted)");
    expect(shell).toMatch(/\.v-count--ink\s*\{\s*background:\s*var\(--ink\)/);
    expect(decl(ruleOf(shell)(".v-count"), "background")).toBe("var(--note)");
    expect(decl(ruleOf(shell)(".v-count"), "min-width")).toBe("16px");
    expect(decl(ruleOf(shell)(".v-count"), "height")).toBe("16px");
  });

  it("PN-1 dock and rail: one island (12 px radius, sh-2, paper), a 40 px rail of 32 px buttons 2 px apart", () => {
    const d = rule(".v-dock");
    expect(decl(d, "display")).toBe("flex");
    expect(decl(d, "border-radius")).toBe("var(--r-4)");
    expect(tokens).toMatch(/--r-4:\s*12px;/);
    expect(decl(d, "box-shadow")).toBe("var(--sh-2)");
    expect(decl(d, "background")).toBe("var(--paper)");
    expect(decl(d, "overflow")).toBe("hidden");
    const r = rule(".v-railcol");
    expect(decl(r, "flex-direction")).toBe("column");
    expect(decl(r, "gap")).toBe("2px");
    expect(decl(r, "padding")).toBe("4px");
    expect(decl(r, "width")).toBe("40px");
    expect(decl(r, "box-sizing")).toBe("border-box");
    // 32 px buttons + 4 px inset each side = the 40 px rail (E02 Geometry).
    expect(decl(ruleOf(shell)(".v-ib"), "width")).toBe("32px");
    expect(decl(rule(".v-railcol + .v-pan"), "border-left")).toBe("1px solid var(--line)");
  });

  it("PN-2 panel frame: 264 px held to 220 to 400, a column that lets its list scroll, a col-resize edge", () => {
    const p = rule(".v-pan");
    expect(decl(p, "width")).toBe("clamp(220px, var(--v-pan-w, 264px), 400px)");
    expect(decl(p, "box-sizing")).toBe("border-box");
    expect(decl(p, "flex-direction")).toBe("column");
    expect(decl(p, "flex")).toBe("none");
    expect(decl(p, "min-height")).toBe("0");
    expect(decl(p, "position")).toBe("relative");
    expect(decl(rule(".v-pan[hidden]"), "display")).toBe("none");
    const e = rule(".v-pan-edge");
    expect(decl(e, "cursor")).toBe("col-resize");
    expect(decl(e, "width")).toBe("6px");
    expect(decl(e, "right")).toBe("0");
    expect(decl(e, "touch-action")).toBe("none");
    expect(decl(rule(".v-pan-edge:focus-visible"), "box-shadow")).toBe("inset -2px 0 0 var(--sel)");
    const l = rule(".v-list");
    expect(decl(l, "flex")).toBe("1");
    expect(decl(l, "min-height")).toBe("0");
    expect(decl(l, "overflow-y")).toBe("auto");
    expect(decl(l, "overscroll-behavior")).toBe("contain");
    // The list's scrollbar stays clear of the 6 px drag edge; its rows keep their 6 px inset.
    expect(decl(rule(".v-pan-edge ~ .v-list, .v-list:has(~ .v-pan-edge)"), "margin-right")).toBe("6px");
    expect(decl(rule(":is(.v-pan-edge ~ .v-list, .v-list:has(~ .v-pan-edge)) > :is(.v-li, .v-dec, .v-sep)"), "margin-right")).toBe("0");
  });

  it("header: 40 px, 12 px in, a 12.5 px semibold title, a muted mono count and 26 px buttons", () => {
    const h = rule(".v-ph");
    expect(decl(h, "height")).toBe("40px");
    expect(decl(h, "padding")).toBe("0 6px 0 12px");
    expect(decl(h, "gap")).toBe("6px");
    expect(decl(rule(".v-ph b"), "font-size")).toBe("12.5px");
    expect(decl(rule(".v-ph b"), "flex")).toBe("1");
    expect(decl(rule(".v-ph b"), "font-weight")).toBe("var(--fw-semibold)");
    expect(decl(rule(".v-ph .n"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-ph .n"), "font")).toBe("var(--fw-regular) var(--fs-label) var(--mono)");
    expect(decl(rule(".v-ph .v-ib"), "width")).toBe("26px");
    expect(decl(rule(".v-ph .v-ib"), "height")).toBe("26px");
  });

  it("search: 30 px on the fill, 8 px in, a 13 px glyph, an input in ink with a muted placeholder, an inset focus ring", () => {
    const s = rule(".v-search");
    expect(px(decl(s, "height"))).toBe(30);
    expect(decl(s, "margin")).toBe("0 8px 6px");
    expect(decl(s, "padding")).toBe("0 8px");
    expect(decl(s, "border-radius")).toBe("var(--r-3)");
    expect(decl(s, "background")).toBe("var(--fill)");
    expect(decl(s, "color")).toBe("var(--muted)");
    expect(decl(rule(".v-search svg"), "width")).toBe("13px");
    expect(decl(rule(".v-search input"), "color")).toBe("var(--ink)");
    expect(decl(rule(".v-search input::placeholder"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-search:focus-within"), "box-shadow")).toBe("var(--focus-ring-inset)");
  });

  it("filters: 24 px pills, 4 px apart, ink-2 on the fill; the applied one ink; hover and press fill; focus ringed", () => {
    expect(decl(rule(".v-filters"), "gap")).toBe("4px");
    expect(decl(rule(".v-filters"), "padding")).toBe("0 8px 8px");
    const f = rule(".v-filter");
    expect(px(decl(f, "height"))).toBe(24);
    expect(decl(f, "padding")).toBe("0 8px");
    expect(decl(f, "border-radius")).toBe("var(--r-pill)");
    expect(decl(f, "background")).toBe("var(--fill)");
    expect(decl(f, "color")).toBe("var(--ink-2)");
    expect(decl(f, "font-size")).toBe("var(--fs-label)");
    expect(decl(f, "font-weight")).toBe("var(--fw-medium)");
    const on = '.v-filter:is(.v-filter--on, [aria-pressed="true"], [aria-checked="true"])';
    expect(decl(rule(`${on}, ${on}:is(:hover, :active)`), "background")).toBe("var(--ink)");
    expect(decl(rule(`${on}, ${on}:is(:hover, :active)`), "color")).toBe("var(--on-ink)");
    expect(decl(rule(":is(button, a).v-filter:hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(":is(button, a).v-filter:active"), "background")).toBe("var(--fill-on)");
    expect(decl(rule(".v-filter:focus-visible"), "box-shadow")).toBe("var(--focus-ring)");
  });

  it("rows: every panel row is at least 28 px; a tree indents 12 px a level; thumbnails, twisty and kinds per editor2.css", () => {
    expect(decl(rule(".v-pan .v-li"), "min-height")).toBe("var(--row)");
    expect(px("var(--row)")).toBeGreaterThanOrEqual(28);
    expect(px(decl(menu(".v-li"), "height"))).toBeGreaterThanOrEqual(28);
    expect(decl(rule(".v-dec"), "min-height")).toBe("var(--row)");
    expect(decl(rule(".v-tree > .v-li"), "padding-left")).toBe("calc(8px + var(--v-depth, 0) * 12px)");
    const t = rule(".v-thumb");
    expect(decl(t, "width")).toBe("26px");
    expect(decl(t, "height")).toBe("18px");
    expect(decl(t, "border-radius")).toBe("var(--r-1)");
    expect(decl(t, "background")).toBe("var(--white)");
    expect(decl(t, "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
    expect(decl(rule(".v-thumb--draft"), "background")).toBe("repeating-linear-gradient(135deg, var(--fill) 0 4px, var(--paper) 4px 8px)");
    expect(decl(rule(".v-thumb--err"), "box-shadow")).toBe("inset 0 0 0 1.5px var(--danger)");
    const tw = rule(".v-tw");
    expect(decl(tw, "width")).toBe("10px");
    expect(decl(tw, "color")).toBe("var(--muted)");
    expect(decl(tw, "font-size")).toBe("9px");
    // As a button: 10 px drawn, 24 px to hit.
    expect(decl(rule("button.v-tw::before"), "inset")).toBe("0 -7px");
    expect(10 + 7 + 7).toBeGreaterThanOrEqual(24);
    expect(decl(rule(".v-kind"), "border")).toBe("1.5px solid var(--muted)");
    expect(decl(rule(".v-kind--comp"), "border-color")).toBe("var(--component)");
    expect(decl(rule(".v-li .r--err"), "color")).toBe("var(--danger)");
  });

  it("states: empty, loading and error are designed; the skeleton waits 300 ms and crossfades in", () => {
    const s = rule(".v-pstate");
    expect(decl(s, "flex-direction")).toBe("column");
    expect(decl(s, "text-align")).toBe("center");
    expect(decl(s, "color")).toBe("var(--muted)");
    expect(decl(rule(".v-pstate b"), "color")).toBe("var(--ink)");
    expect(decl(rule(".v-pstate--err b"), "color")).toBe("var(--danger)");
    expect(decl(rule(".v-li--skel .v-thumb"), "background")).toBe("var(--fill)");
    expect(decl(rule(".v-skel"), "background")).toBe("var(--fill)");
    expect(decl(rule('.v-list[aria-busy="true"] > .v-li--skel'), "animation")).toBe("v-skel-in 120ms linear 300ms backwards");
  });

  it("PN-10 Decisions row: the pick, its losers as drafts, the reason, the votes, where and the step link", () => {
    const d = rule(".v-dec");
    expect(decl(d, "flex-direction")).toBe("column");
    expect(decl(d, "margin")).toBe("0 6px");
    expect(decl(d, "padding")).toBe("8px");
    expect(decl(d, "border-radius")).toBe("var(--r-3)");
    expect(decl(rule(".v-dec .t b"), "font-weight")).toBe("var(--fw-semibold)");
    expect(decl(rule(".v-dec .t .r"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-dec .lost"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-dec .why"), "color")).toBe("var(--ink)");
    expect(decl(rule(".v-dec .m .step"), "font-family")).toBe("var(--mono)");
    expect(decl(rule(".v-dec .m .step"), "text-decoration")).toBe("none");
    expect(decl(rule(".v-dec--sel"), "background")).toBe("var(--sel-soft)");
    expect(decl(rule(':is(button, a, [role="option"]).v-dec:hover:not(.v-dec--sel)'), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".v-dec:focus-visible"), "box-shadow")).toBe("var(--focus-ring-inset)");
    // A search hit (PN-10 "found by searching a word from its reason").
    expect(decl(rule(".v-pan mark"), "background")).toBe("var(--note-soft)");
  });

  it("text reads at 4.5:1 in light, the dark block and .e-dark, on paper and on every fill a panel draws", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const paper = colour(theme, "--paper");
      const c = (t: string) => colour(theme, t);
      const ratios: Record<string, number> = {
        title: contrast(c("--ink"), paper),
        count: contrast(c("--muted"), paper),
        reason: contrast(c("--ink-2"), paper),
        placeholder: contrast(c("--muted"), c("--fill")),
        placeholderOnHover: contrast(c("--muted"), c("--fill-hover")),
        filter: contrast(c("--ink-2"), c("--fill")),
        filterHover: contrast(c("--ink"), c("--fill-hover")),
        filterPress: contrast(c("--ink"), c("--fill-on")),
        filterOn: contrast(c("--on-ink"), c("--ink")),
        rowDetailOnCurrent: contrast(c("--muted"), c("--fill")),
        rowOnSel: contrast(c("--ink"), over(c("--sel-soft"), paper)),
        rowDetailOnSel: contrast(c("--muted"), over(c("--sel-soft"), paper)),
        problem: contrast(c("--danger"), paper),
        problemOnCurrent: contrast(c("--danger"), c("--fill")),
        searchHit: contrast(c("--ink"), over(c("--note-soft"), paper)),
        badgeComments: contrast(c("--on-note"), c("--note")),
        badgeChecks: contrast(c("--on-ink"), c("--ink")),
      };
      for (const [what, ratio] of Object.entries(ratios)) expect(ratio, `${name} ${what}`).toBeGreaterThanOrEqual(4.5);
      // Non-text: the layer glyphs and the error ring read at 3:1 on paper.
      for (const g of ["--muted", "--component", "--danger"]) expect(contrast(c(g), paper), `${name} ${g}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("uses only the inspa tokens: no literal colour anywhere", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(\s*\d/);
    expect(css).not.toMatch(/(?<![-\w])(?:white|black)(?![-\w])/);
  });

  it("every token it reads is an inspa token, and every one that turns dark turns dark under .e-dark too", () => {
    // --v-pan-w (the dragged width), --v-depth (a tree row's level) and --v-w (a skeleton bar's width) are set by the editor.
    expect(tokenProblems(css, ["--v-pan-w", "--v-depth", "--v-w"])).toEqual([]);
  });

  it("motion: the panel slides 8 px and fades in 220 ms ease-in-out, out in 140 ms ease-exit; reduced motion crossfades", () => {
    const pose = rule(".v-pan:is([data-starting-style], [data-ending-style])");
    expect(decl(pose, "opacity")).toBe("0");
    expect(decl(pose, "transform")).toBe("translateX(-8px)");
    const motion = block(css, "@media (prefers-reduced-motion: no-preference) {");
    const inner = ruleOf(motion);
    expect(decl(inner(".v-pan"), "transition")).toBe("transform var(--dur-3) var(--ease-in-out), opacity var(--dur-3) var(--ease-in-out)");
    expect(decl(inner(".v-pan[data-ending-style]"), "transition")).toBe("transform var(--dur-2) var(--ease-exit), opacity var(--dur-2) var(--ease-exit)");
    expect(tokens).toMatch(/--dur-3:\s*220ms;/);
    expect(tokens).toMatch(/--dur-2:\s*140ms;/);
    const reduce = block(css, "@media (prefers-reduced-motion: reduce) {");
    const still = ruleOf(reduce);
    expect(decl(still(".v-pan:is([data-starting-style], [data-ending-style])"), "transform")).toBe("none");
    expect(decl(still(".v-pan"), "transition")).toBe("opacity 120ms linear");
    // No transition outside those blocks: hover and press change fills in the same frame. Only transform and opacity move.
    const outside = css
      .replace(`@media (prefers-reduced-motion: no-preference) {${motion}}`, "")
      .replace(`@media (prefers-reduced-motion: reduce) {${reduce}}`, "");
    expect(outside).not.toMatch(/\btransition\s*:/);
    for (const t of `${motion}${reduce}`.matchAll(/transition:\s*([^;]+);/g)) {
      for (const part of t[1]!.split(",")) expect(part.trim().split(/\s+/)[0]).toMatch(/^(transform|opacity)$/);
    }
    for (const k of css.matchAll(/@keyframes\s+[\w-]+\s*\{([\s\S]*?\})\s*\}/g)) {
      for (const p of k[1]!.matchAll(/([\w-]+)\s*:/g)) expect(p[1]).toMatch(/^(transform|opacity)$/);
    }
  });
});
