// Rail and panels (#461, #313): @inspa/kit/rail.css draws the v2 rail and the panel it opens as one island (E08
// PN-1, PN-2), the panels' search, filters, list, thumbnails, tree parts and designed states (no Decisions rows: there
// is no Decisions panel), with the master doc's sizes (project/editor2.css), on the inspa tokens only. The buttons, badges and
// rows are shell.css's and menu.css's, reused, not forked. Only the panel's open and close move, on @inspa/kit/motion's liquid recipes (V3-01), not
// CSS. Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { colour, contrast, dark, decl, eDark, eNeutral, kit, light, over, read, ruleOf, rules, tokenProblems, tokens } from "./css";

const css = read("rail.css");
const rule = ruleOf(css);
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

  it("PN-1 dock and rail: one island (14 px radius, sh-2, paper), a 40 px rail of 32 px buttons 2 px apart", () => {
    const d = rule(".v-dock");
    expect(decl(d, "display")).toBe("flex");
    expect(decl(d, "border-radius")).toBe("var(--r-4)");
    expect(tokens).toMatch(/--r-4:\s*14px;/);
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
    expect(decl(rule(":is(.v-pan-edge ~ .v-list, .v-list:has(~ .v-pan-edge)) > :is(.v-li, .v-sep)"), "margin-right")).toBe("0");
  });

  it("header: 40 px, 12 px in, a 13 px semibold title, a muted mono count and 26 px buttons", () => {
    const h = rule(".v-ph");
    expect(decl(h, "height")).toBe("40px");
    expect(decl(h, "padding")).toBe("0 6px 0 12px");
    expect(decl(h, "gap")).toBe("6px");
    expect(decl(rule(".v-ph b"), "font-size")).toBe("var(--fs-ui)");
    expect(decl(rule(".v-ph b"), "flex")).toBe("1");
    expect(decl(rule(".v-ph b"), "font-weight")).toBe("var(--fw-semibold)");
    expect(decl(rule(".v-ph .n"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-ph .n"), "font")).toBe("var(--fw-regular) var(--fs-label) var(--mono)");
    expect(decl(rule(".v-ph .v-ib"), "width")).toBe("26px");
    expect(decl(rule(".v-ph .v-ib"), "height")).toBe("26px");
  });

  it("search: 32 px on the fill, 8 px in, a 13 px glyph, an input in ink with a muted placeholder, an inset focus ring", () => {
    const s = rule(".v-search");
    expect(px(decl(s, "height"))).toBe(32);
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

  it("states: empty, loading and error are designed; the skeleton waits 300 ms and crossfades in", () => {
    const s = rule(".v-pstate");
    expect(decl(s, "flex-direction")).toBe("column");
    expect(decl(s, "text-align")).toBe("center");
    expect(decl(s, "color")).toBe("var(--muted)");
    expect(decl(rule(".v-pstate b"), "color")).toBe("var(--ink)");
    expect(decl(rule(".v-pstate--err b"), "color")).toBe("var(--danger)");
    expect(decl(rule(".v-li--skel .v-thumb"), "background")).toBe("var(--fill)");
    expect(decl(rule(".v-skel"), "background")).toBe("var(--fill)");
    expect(decl(rule('.v-list[aria-busy="true"] > .v-li--skel'), "animation")).toBe("v-skel-in var(--dur-fade) linear 300ms backwards");
  });

  it('no Decisions row: there is no Decisions panel (master doc › Decisions log, "Picks in History")', () => {
    expect(rules(css).has(".v-dec")).toBe(false);
    // A search hit in a panel's list.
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
    expect(light).toMatch(/--measure:\s*#e0367a;/);
    expect(dark).not.toMatch(/--measure:/);
    expect(eDark).not.toMatch(/--measure:/);
  });

  it("motion (V3-01): the panel moves only on liquid (enter on glide, exit on the 120 ms fade), never a CSS transition", () => {
    // liquid.enter / liquid.exit (motion.js) paint transform and opacity inline on every frame and own data-state;
    // a CSS transition or a [data-starting-style] pose on .v-pan would lag behind them or fight them (T-MO-05, T-MO-06).
    expect(css).not.toMatch(/\btransition\s*:/);
    expect(css).not.toMatch(/\.v-pan[^{]*\[data-(starting|ending)-style\]/);
    expect(css).not.toMatch(/prefers-reduced-motion/);
    // The only keyframes left (the skeleton's fade-in) move transform or opacity only.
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
    expect(rules(css).has(":where(button, a):where(.v-filter, .v-tw, .v-pan-edge, .v-lock, .v-libc, .v-chk, .v-thr, .v-tok, .v-sp)")).toBe(true);
    // Row buttons are shell.css's .v-tb at 24 px.
    const sm = rule(".v-tb--sm");
    expect(px(decl(sm, "height"))).toBe(26);
    expect(decl(sm, "font-size")).toBe("var(--fs-small)");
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
