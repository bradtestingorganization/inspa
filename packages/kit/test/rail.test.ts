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
    expect(decl(p, "width")).toBe("clamp(220px, var(--v-pan-w, var(--v-pan-base)), 400px)");
    expect(decl(p, "--v-pan-base")).toBe("264px");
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
    expect(decl(rule(":where(.v-pan, .v-tree) .v-kind"), "border")).toBe("1.5px solid var(--muted)");
    expect(decl(rule(":where(.v-pan, .v-tree) .v-kind--comp"), "border-color")).toBe("var(--component)");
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
    // --v-c (a token swatch's colour, the user's value) too (#522). --measure is the canvas kit's measurement pink,
    // the same in both themes by design (tokens.css "Canvas kit"; SAME_IN_BOTH in css.ts): the spacing bar is that
    // measurement, so it has no dark value to need.
    expect(tokenProblems(css, ["--v-pan-w", "--v-pan-base", "--v-depth", "--v-w", "--v-c"])).toEqual([]);
    expect(light).toMatch(/--measure:\s*#e2366f;/);
    expect(dark).not.toMatch(/--measure:/);
    expect(eDark).not.toMatch(/--measure:/);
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

// Panel bodies (#522): E08 PN-3 to PN-9 and E05 FR-14 Flows, on the same rows, groups and buttons.
describe("@inspa/kit panel bodies (#522)", () => {
  it("still reuses the kit's rows, swatches, segments and avatars instead of forking them", () => {
    for (const sel of [".v-li", ".v-gh", ".v-sw", ".v-iseg", ".v-av", ".v-tb", ".v-ib"]) {
      expect(rules(css).has(sel), sel).toBe(false);
    }
    // Every button-shaped body part loses the browser's chrome.
    expect(rules(css).has(":where(button, a):where(.v-filter, .v-tw, .v-dec, .v-pan-edge, .v-lock, .v-libc, .v-chk, .v-thr, .v-tok, .v-sp)")).toBe(true);
    // Row buttons are shell.css's .v-tb at 24 px.
    const sm = rule(".v-tb--sm");
    expect(px(decl(sm, "height"))).toBe(24);
    expect(decl(sm, "font-size")).toBe("var(--fs-small)");
  });

  it("PN-3 Screens with Flows: indented numbered steps, ink badges when picked, a 30% dim hook and frame numbers", () => {
    expect(decl(rule(".v-flow"), "flex-direction")).toBe("column");
    expect(decl(rule(".v-li--step"), "padding-left")).toBe("30px");
    const s = rule(".v-step");
    expect(decl(s, "color")).toBe("var(--muted)");
    expect(decl(s, "font")).toBe("var(--fw-regular) var(--fs-label) / 1 var(--mono)");
    expect(decl(s, "font-variant-numeric")).toBe("tabular-nums");
    const on = rule(".v-flow--on .v-step");
    expect(decl(on, "background")).toBe("var(--ink)");
    expect(decl(on, "color")).toBe("var(--on-ink)");
    // The canvas dim is connectors.css's one flow-dim API (#748): rail.css only names it in its header.
    expect(css).not.toMatch(/\.v-flow-dim|\[data-flow-dim\]/);
    const n = rule(".v-stepn");
    expect(decl(n, "height")).toBe("20px");
    expect(decl(n, "min-width")).toBe("20px");
    expect(decl(n, "background")).toBe("var(--ink)");
    expect(decl(n, "pointer-events")).toBe("none");
    // "+ New" on a group head is a real button with a ring.
    expect(decl(rule(".v-gh :is(button, a).r:focus-visible"), "box-shadow")).toBe("var(--focus-ring)");
    expect(decl(rule(".v-gh :is(button, a).r::before"), "inset")).toBe("-5px 0");
  });

  it("PN-4 Layers: conditional parts in muted italics, glyph at half; a lock glyph shown on hover, focus or when on", () => {
    expect(decl(rule(".v-li--cond"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-li--cond > i"), "font-style")).toBe("italic");
    expect(decl(rule(".v-li--cond .v-kind"), "opacity")).toBe("0.5");
    const l = rule(".v-lock");
    expect(decl(l, "opacity")).toBe("0");
    expect(decl(l, "width")).toBe("16px");
    // 16 px drawn, 24 px to hit.
    expect(decl(rule(".v-lock::before"), "inset")).toBe("-4px");
    expect(16 + 4 + 4).toBeGreaterThanOrEqual(24);
    expect(decl(rule('.v-li:is(:hover, :focus-within, [data-highlighted]) .v-lock, .v-lock:is(.v-lock--on, [aria-pressed="true"])'), "opacity")).toBe("1");
    expect(decl(rule(".v-lock:focus-visible"), "box-shadow")).toBe("var(--focus-ring)");
  });

  it("PN-5 Components: a two-column grid of 8 px cards on --raised, a 34 px preview on app white, lifted with sh-2", () => {
    const g = rule(".v-lib");
    expect(decl(g, "grid-template-columns")).toBe("repeat(2, minmax(0, 1fr))");
    expect(decl(g, "gap")).toBe("6px");
    const c = rule(".v-libc");
    expect(decl(c, "border-radius")).toBe("var(--r-3)");
    expect(px(decl(c, "border-radius"))).toBe(8);
    expect(decl(c, "background")).toBe("var(--raised)");
    expect(decl(c, "padding")).toBe("8px");
    const pv = rule(".v-libc .pv");
    expect(decl(pv, "height")).toBe("34px");
    expect(decl(pv, "background")).toBe("var(--white)");
    expect(decl(pv, "box-shadow")).toBe("inset 0 0 0 1px var(--line)");
    expect(decl(rule(".v-libc small"), "color")).toBe("var(--muted)");
    const lift = rule(".v-libc:is(.v-libc--lift, [data-lifted])");
    expect(decl(lift, "box-shadow")).toBe("var(--sh-2)");
    expect(decl(lift, "cursor")).toBe("grabbing");
    // The same lift as @inspa/kit/reorder.
    expect(decl(ruleOf(read("reorder.css"))("[data-lifted]"), "box-shadow")).toBe("var(--sh-2)");
  });

  it("PN-6 Tokens: colour rows with two 28 px swatches and the uses; spacing rows with an 8 px --measure bar at 50%", () => {
    expect(decl(rule(".v-tok"), "grid-template-columns")).toBe("110px 28px 28px minmax(0, 1fr)");
    const sw = rule(".v-tok i");
    expect(decl(sw, "width")).toBe("28px");
    expect(decl(sw, "background")).toBe("var(--v-c, var(--white))");
    expect(decl(sw, "box-shadow")).toBe("inset 0 0 0 1px color-mix(in srgb, var(--ink) 15%, transparent)");
    expect(decl(rule(".v-tok .n, .v-sp .n"), "font")).toBe("var(--fw-regular) var(--fs-label) / var(--lh-label) var(--mono)");
    expect(decl(rule(".v-tok .v, .v-sp .v"), "text-align")).toBe("right");
    expect(decl(rule(".v-tok .v, .v-sp .v"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-sp"), "grid-template-columns")).toBe("70px minmax(0, 1fr) 30px");
    const bar = rule(".v-sp i");
    expect(decl(bar, "height")).toBe("8px");
    expect(decl(bar, "background")).toBe("var(--measure)");
    expect(decl(bar, "opacity")).toBe("0.5");
    expect(decl(bar, "width")).toBe("var(--v-w, 0)");
  });

  it("PN-7 Assets: a three-column grid of 56 px tiles on app white, a six-column icon row on --raised, a dashed drop ring", () => {
    expect(decl(rule(".v-assets"), "grid-template-columns")).toBe("repeat(3, minmax(0, 1fr))");
    const tile = rule(".v-assets > *");
    expect(decl(tile, "height")).toBe("56px");
    expect(decl(tile, "background")).toBe("var(--white)");
    expect(decl(tile, "object-fit")).toBe("cover");
    expect(decl(rule(".v-icons"), "grid-template-columns")).toBe("repeat(6, minmax(0, 1fr))");
    expect(decl(rule(".v-icons .v-ib"), "background")).toBe("var(--raised)");
    const drop = rule(".v-list:is(.v-list--drop, [data-drop-over])");
    // surfaces.css's .v-drop (the SF-8 overlay on a frame) stays its own.
    expect(rules(css).has(".v-drop")).toBe(false);
    expect(decl(drop, "outline")).toBe("1.5px dashed var(--sel)");
    expect(decl(drop, "background")).toBe("var(--sel-soft)");
  });

  it("PN-8 Checks: a 32 px row (glyph, text, Fix on the right), severities, an ok group count", () => {
    const c = rule(".v-chk");
    expect(decl(c, "min-height")).toBe("32px");
    expect(decl(c, "gap")).toBe("8px");
    expect(decl(c, "padding")).toBe("4px 8px");
    expect(decl(c, "margin")).toBe("0 6px");
    expect(decl(rule(".v-chk > .v-tb"), "margin-left")).toBe("auto");
    expect(decl(rule(".v-chk code"), "font")).toBe("var(--fw-regular) 11.5px / 16px var(--mono)");
    expect(decl(rule(".v-chk .m"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-sev--err"), "color")).toBe("var(--danger)");
    expect(decl(rule(".v-sev--warn"), "color")).toBe("var(--warn)");
    expect(decl(rule(".v-gh .r--ok"), "color")).toBe("var(--ok)");
    expect(decl(rule(':is(button, a, [role="option"]).v-chk:hover, .v-chk[data-highlighted]'), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".v-chk:focus-visible"), "box-shadow")).toBe("var(--focus-ring-inset)");
  });

  it("PN-9 Comments: an 8 px thread row (pin, who, on what, age, two lines, where) and a Proposed run with its buttons", () => {
    const t = rule(".v-thr");
    expect(decl(t, "border-radius")).toBe("var(--r-3)");
    expect(decl(t, "padding")).toBe("10px 12px");
    expect(decl(t, "color")).toBe("var(--ink-2)");
    expect(decl(rule(".v-thr .t"), "color")).toBe("var(--ink)");
    expect(decl(rule(".v-thr .t .on"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-thr .t .r"), "margin-left")).toBe("auto");
    expect(decl(rule(".v-thr p"), "-webkit-line-clamp")).toBe("2");
    expect(decl(rule(".v-thr .m"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-thr--on"), "background")).toBe("var(--fill)");
    expect(decl(rule(".v-thr--prop"), "box-shadow")).toBe("inset 0 0 0 1px var(--line)");
    expect(decl(rule(".v-thr .a"), "gap")).toBe("6px");
    const pin = rule(".v-thr-pin");
    expect(decl(pin, "width")).toBe("20px");
    expect(decl(pin, "background")).toBe("var(--note)");
    expect(decl(pin, "color")).toBe("var(--on-note)");
    expect(decl(rule(".v-thr-pin--agent"), "background")).toMatch(/^conic-gradient\(var\(--spark-1\)/);
  });

  it("body text reads at 4.5:1 in light, the dark block and .e-dark, on every ground the bodies draw", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const paper = colour(theme, "--paper");
      const c = (t: string) => colour(theme, t);
      const ratios: Record<string, number> = {
        stepNumber: contrast(c("--muted"), paper),
        stepBadge: contrast(c("--on-ink"), c("--ink")),
        stepOnCurrent: contrast(c("--muted"), c("--fill")),
        condition: contrast(c("--muted"), paper),
        cardName: contrast(c("--ink"), c("--raised")),
        cardFolder: contrast(c("--muted"), c("--raised")),
        cardHover: contrast(c("--ink"), c("--fill-hover")),
        tokenName: contrast(c("--ink"), paper),
        tokenUses: contrast(c("--muted"), paper),
        checkText: contrast(c("--ink"), paper),
        checkMeta: contrast(c("--muted"), paper),
        checkMetaHover: contrast(c("--muted"), c("--fill-hover")),
        fix: contrast(c("--ink"), c("--fill")),
        allAA: contrast(c("--ok"), paper),
        threadText: contrast(c("--ink-2"), paper),
        threadOnOpen: contrast(c("--ink-2"), c("--fill")),
        threadMetaOnOpen: contrast(c("--muted"), c("--fill")),
        pinNumber: contrast(c("--on-note"), c("--note")),
        runIt: contrast(c("--on-ink"), c("--ink")),
        dropHint: contrast(c("--ink"), over(c("--sel-soft"), paper)),
      };
      for (const [what, ratio] of Object.entries(ratios)) expect(ratio, `${name} ${what}`).toBeGreaterThanOrEqual(4.5);
      // Non-text: severity glyphs, the drop ring and the lock read at 3:1 on paper.
      for (const g of ["--danger", "--warn", "--sel", "--muted"]) expect(contrast(c(g), paper), `${name} ${g}`).toBeGreaterThanOrEqual(3);
    }
  });
});
