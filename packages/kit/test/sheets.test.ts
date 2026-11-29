// Sheet bodies (#636, #313): @inspa/kit/sheets.css draws what goes inside the Settings sheet (C10, CM-8; E12 SF-1
// Medium) and the History panel (E12 SF-10) with the master doc's sizes (the C10 Connections and E12 Surfaces boards
// on project/editor2.css), on the inspa tokens only, with text at 4.5:1 in light, the OS dark block and .e-dark.
// Nothing here moves (the sheet's rise is islands.css's). Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { colour, contrast, dark, decl, eDark, eNeutral, kit, light, names, over, read, ruleOf, tokenProblems, tokens, used } from "./css";

const css = read("sheets.css");
const rule = ruleOf(css);
const THEMES = { light, dark, ".e-dark": eDark, ".e-neutral": eNeutral };

describe("@inspa/kit sheets (#636)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./sheets.css"]).toBe("./sheets.css");
    expect(pkg.files).toContain("sheets.css");
  });

  it("Settings layout (C10): a 168 px nav column with a hairline, and a scrolling 10 px column body, 10 px 20 px in", () => {
    expect(decl(rule(".v-set"), "display")).toBe("flex");
    const nav = rule(".v-set-nav");
    expect(decl(nav, "width")).toBe("168px");
    expect(decl(nav, "flex")).toBe("none");
    expect(decl(nav, "padding")).toBe("10px 0");
    expect(decl(nav, "gap")).toBe("2px");
    expect(decl(nav, "border-right")).toBe("1px solid var(--line)");
    const on = rule('.v-set-nav .v-li:is([aria-current="page"], .v-li--on)');
    expect(decl(on, "background")).toBe("var(--fill)");
    expect(decl(on, "font-weight")).toBe("var(--fw-semibold)");
    expect(decl(rule(".v-set-nav .v-li svg"), "width")).toBe("14px");
    const body = rule(".v-set-body");
    expect(decl(body, "padding")).toBe("10px 20px");
    expect(decl(body, "gap")).toBe("10px");
    expect(decl(body, "overflow")).toBe("auto");
    expect(decl(body, "min-width")).toBe("0");
  });

  it("section header: 12 / 18 semibold ink, the one-line description muted on the right", () => {
    const h = rule(".v-set-sec h3");
    expect(decl(h, "font")).toBe("var(--fw-semibold) var(--fs-small) / var(--lh-ui) var(--sans)");
    expect(tokens).toMatch(/--fs-small:\s*12px;/);
    expect(tokens).toMatch(/--lh-ui:\s*18px;/);
    expect(decl(h, "color")).toBe("var(--ink)");
    const n = rule(".v-set-sec h3 .n");
    expect(decl(n, "margin-left")).toBe("auto");
    expect(decl(n, "color")).toBe("var(--muted)");
    expect(decl(rule(".v-set-sec"), "gap")).toBe("4px");
    const list = rule(".v-set-list");
    expect(decl(list, "border-radius")).toBe("10px");
    expect(decl(list, "box-shadow")).toBe("inset 0 0 0 1px var(--line)");
  });

  it("rows: 32 px (40 px two-line), 10 px gap, 12.5 px ink, a hairline between; the 22 px monogram tile", () => {
    const r = rule(".v-set-row");
    expect(decl(r, "height")).toBe("32px");
    expect(decl(r, "gap")).toBe("10px");
    expect(decl(r, "padding")).toBe("0 8px 0 10px");
    expect(decl(r, "font")).toBe("var(--fw-regular) 12.5px / 16px var(--sans)");
    expect(decl(rule(".v-set-row + .v-set-row"), "border-top")).toBe("1px solid var(--line)");
    expect(decl(rule(".v-set-row--2"), "height")).toBe("40px");
    expect(decl(rule(".v-set-row--2 .tx"), "flex-direction")).toBe("column");
    expect(decl(rule(".v-set-row .tx > span"), "color")).toBe("var(--muted)");
    const m = rule(".v-set-mono");
    expect(decl(m, "width")).toBe("22px");
    expect(decl(m, "height")).toBe("22px");
    expect(decl(m, "border-radius")).toBe("6px");
    expect(decl(m, "background")).toBe("var(--fill)");
    expect(decl(m, "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
    expect(decl(m, "font")).toBe("var(--fw-semibold) 10px / 1 var(--mono)");
  });

  it("agent status, default marker, spend in tabular mono, the 96 px cap field and the copy state", () => {
    expect(decl(rule(".v-set-ok"), "color")).toBe("var(--ok-text)");
    expect(decl(rule(".v-set-ok::before"), "background")).toBe("var(--ok)");
    expect(decl(rule(".v-set-ok::before"), "width")).toBe("6px");
    expect(decl(rule(".v-set-tag"), "background")).toBe("var(--sel-soft)");
    expect(decl(rule(".v-set-tag"), "color")).toBe("var(--sel-text)");
    const s = rule(".v-set-spend");
    expect(decl(s, "font")).toMatch(/var\(--mono\)$/);
    expect(decl(s, "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(rule(".v-set-row .v-f"), "width")).toBe("96px");
    expect(decl(rule(".v-set-cmd"), "height")).toBe("36px");
    expect(decl(rule(".v-set-cmd .v-f"), "flex")).toBe("1");
    const copied = rule(".v-set-cmd[data-copied] .v-sb");
    expect(decl(copied, "background")).toBe("var(--ok-soft)");
    expect(decl(copied, "color")).toBe("var(--ok-text)");
    expect(decl(rule(".v-set-mcp"), "font")).toBe("var(--fw-regular) 11px / 15px var(--mono)");
  });

  it("extensions in mono chips, shortcut keys in 18 px kbd, theme swatches 96 x 60 with a sel ring on the chosen one", () => {
    expect(decl(rule(".v-set-kind"), "font")).toBe("var(--fw-regular) 11px / 20px var(--mono)");
    expect(decl(rule(".v-set-kinds"), "flex-wrap")).toBe("wrap");
    const k = rule(".v-set-row kbd");
    expect(decl(k, "height")).toBe("18px");
    expect(decl(k, "min-width")).toBe("18px");
    expect(decl(k, "font")).toBe("var(--fw-regular) 11px / 18px var(--mono)");
    expect(decl(rule(".v-set-keys .v-set-row"), "justify-content")).toBe("space-between");
    const sw = rule(".v-set-sw");
    expect(decl(sw, "width")).toBe("96px");
    expect(decl(sw, "height")).toBe("60px");
    expect(decl(sw, "background")).toBe("var(--canvas)");
    expect(decl(rule('.v-set-theme:is([aria-checked="true"], .v-set-theme--on) > .v-set-sw'), "box-shadow")).toBe("0 0 0 2px var(--sel)");
  });

  it("buttons: 24 px on the fill, hover and press step the fill, primary in ink, a focus ring", () => {
    const b = rule(".v-sb");
    expect(decl(b, "height")).toBe("24px");
    expect(decl(b, "border-radius")).toBe("6px");
    expect(decl(b, "background")).toBe("var(--fill)");
    expect(decl(rule(".v-sb:hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".v-sb:active"), "background")).toBe("var(--fill-on)");
    expect(decl(rule(".v-sb.p"), "background")).toBe("var(--ink)");
    expect(decl(rule(".v-sb.p"), "color")).toBe("var(--on-ink)");
    expect(decl(rule(".v-sb:focus-visible"), "box-shadow")).toBe("var(--focus-ring)");
  });

  it("History (SF-10): steps of 34 px and up, an 18 px avatar, 10.5 px tabular time; hover, selected and You are here", () => {
    const s = rule(".v-hstep");
    expect(decl(s, "min-height")).toBe("34px");
    expect(decl(s, "padding")).toBe("7px 8px");
    expect(decl(s, "align-items")).toBe("flex-start");
    expect(decl(s, "border-radius")).toBe("6px");
    const av = rule(".v-hstep .v-av");
    expect(decl(av, "width")).toBe("18px");
    expect(decl(av, "height")).toBe("18px");
    const w = rule(".v-hstep .when");
    expect(decl(w, "margin-left")).toBe("auto");
    expect(decl(w, "font")).toBe("var(--fw-regular) 10.5px / 16px var(--mono)");
    expect(decl(w, "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(rule(".v-hstep .d .m"), "font-family")).toBe("var(--mono)");
    expect(decl(rule(".v-hstep:hover"), "background")).toBe("var(--fill-hover)");
    const on = rule('.v-hstep:is([aria-selected="true"], .v-hstep--on)');
    expect(decl(on, "background")).toBe("var(--sel-soft)");
    expect(decl(on, "box-shadow")).toBe("inset 0 0 0 1px var(--sel)");
    const here = rule(".v-here");
    expect(decl(here, "color")).toBe("var(--sel-text)");
    expect(decl(here, "font")).toBe("var(--fw-semibold) var(--fs-label) / 16px var(--sans)");
    expect(decl(rule(".v-here::after"), "height")).toBe("1.5px");
    expect(decl(rule(".v-here::after"), "background")).toBe("var(--sel)");
    const f = rule(".v-history-f");
    expect(decl(f, "border-top")).toBe("1px solid var(--line)");
    expect(decl(f, "gap")).toBe("4px");
  });

  it("text reads at 4.5:1 in light, the dark block, .e-dark and Neutral light", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const c = (t: string) => colour(theme, t);
      const selSoft = over(c("--sel-soft"), c("--paper"));
      const okSoft = over(c("--ok-soft"), c("--paper"));
      const ratios: Record<string, number> = {
        rowName: contrast(c("--ink"), c("--paper")),
        rowLine: contrast(c("--muted"), c("--paper")),
        navOn: contrast(c("--ink"), c("--fill")),
        navHover: contrast(c("--ink"), c("--fill-hover")),
        monogram: contrast(c("--ink-2"), c("--fill")),
        status: contrast(c("--ok-text"), c("--paper")),
        defaultTag: contrast(c("--sel-text"), selSoft),
        copied: contrast(c("--ok-text"), okSoft),
        button: contrast(c("--ink"), c("--fill")),
        buttonHover: contrast(c("--ink"), c("--fill-hover")),
        buttonPress: contrast(c("--ink"), c("--fill-on")),
        primary: contrast(c("--on-ink"), c("--ink")),
        primaryHover: contrast(c("--on-ink"), c("--ink-2")),
        stepTitle: contrast(c("--ink"), c("--paper")),
        stepSub: contrast(c("--muted"), c("--paper")),
        stepSubHover: contrast(c("--ink-2"), c("--fill-hover")),
        stepSubPress: contrast(c("--ink-2"), c("--fill-on")),
        primaryPress: contrast(c("--on-ink"), c("--muted")),
        stepSelected: contrast(c("--ink-2"), selSoft),
        stepSelectedTitle: contrast(c("--ink"), selSoft),
        here: contrast(c("--sel-text"), c("--paper")),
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
    expect(tokenProblems(css, [])).toEqual([]);
  });

  it("Home nav (C02): a 232 px column with a hairline, the on row filled, mono tabular counts, the hint", () => {
    expect(decl(rule(".v-home"), "display")).toBe("flex");
    const nav = rule(".v-home-nav");
    expect(decl(nav, "width")).toBe("232px");
    expect(decl(nav, "flex")).toBe("none");
    expect(decl(nav, "border-right")).toBe("1px solid var(--line)");
    const on = rule('.v-home-nav .v-li:is([aria-current]:not([aria-current="false"]), .v-li--on)');
    expect(decl(on, "background")).toBe("var(--fill)");
    expect(decl(on, "font-weight")).toBe("var(--fw-semibold)");
    expect(decl(rule(".v-home-nav .v-li .r"), "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(rule(".v-home-nav .v-li > svg"), "width")).toBe("14px");
    expect(decl(rule(".v-home-hint"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-home-hint"), "font")).toBe("var(--fw-regular) 11.5px / 16px var(--sans)");
  });

  it("Home search focus (fix from #586): one two-tone ring outside it (1 px paper, 2 px sel), no browser outline", () => {
    expect(decl(rule(".v-home .v-search:focus-within"), "box-shadow")).toBe("var(--focus-ring)");
    expect(tokens).toMatch(/--focus-ring:\s*0 0 0 1px var\(--paper\), 0 0 0 3px var\(--sel\);/);
    expect(decl(rule(".v-home .v-search input:focus-visible"), "outline")).toBe("none");
  });

  it("the folder drag-over and the drop panel's drag-over use .v-drop's ring tokens; the panel rests dashed", () => {
    const drop = ruleOf(read("surfaces.css"))(".v-drop");
    const fill = decl(drop, "background");
    expect(fill).toBe("linear-gradient(var(--sel-soft), var(--sel-soft)), var(--paper)");
    const row = rule(".v-home-nav .v-li[data-drop-over], .v-home-nav [data-drop-over] > .v-li");
    expect(decl(row, "background")).toBe(fill);
    expect(decl(row, "box-shadow")).toBe("inset 0 0 0 1.5px var(--sel)");
    expect(decl(row, "color")).toBe(decl(drop, "color"));
    const panel = rule(".v-home-add[data-drop-over]");
    expect(decl(panel, "background")).toBe(fill);
    expect(decl(panel, "box-shadow")).toBe(decl(drop, "box-shadow"));
    expect(decl(panel, "color")).toBe("var(--sel-text)");
    expect(decl(panel, "border-color")).toBe("transparent");
    expect(decl(rule(".v-home-add"), "border")).toBe("1.5px dashed var(--line-strong)");
  });

  it("Home body: the header, the 2 : 1 blocks that stack in a narrow sheet, the project block on raised", () => {
    const body = rule(".v-home-body");
    expect(decl(body, "overflow")).toBe("auto");
    expect(decl(body, "container")).toBe("v-home / inline-size");
    expect(decl(rule(".v-home-hd h2"), "font")).toBe("var(--fw-semibold) var(--fs-heading) / var(--lh-heading) var(--sans)");
    expect(decl(rule(".v-home-hd .sub"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-home-blocks"), "grid-template-columns")).toBe("minmax(0, 2fr) minmax(0, 1fr)");
    expect(css).toMatch(/@container v-home \(max-width: 760px\) \{\s*\.v-home-blocks \{ grid-template-columns: minmax\(0, 1fr\); \}/);
    const proj = rule(".v-home-proj");
    expect(decl(proj, "background")).toBe("var(--raised)");
    expect(decl(proj, "border-radius")).toBe("14px");
    expect(decl(proj, "box-shadow")).toBe("inset 0 0 0 1px var(--line)");
    expect(decl(rule(".v-home-proj-h .m"), "font")).toBe("var(--fw-regular) 11px / 16px var(--mono)");
    expect(decl(rule(".v-home-ctx .n"), "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(rule(".v-home-fix"), "color")).toBe("var(--sel-text)");
  });

  it("design cards: a 16:10 thumbnail, a responsive grid, hover is the fill and sh-2, press fill-on, tabular meta", () => {
    expect(decl(rule(".v-home-cards"), "grid-template-columns")).toBe("repeat(auto-fill, minmax(200px, 1fr))");
    expect(decl(rule(".v-home-card > .v-thumb"), "aspect-ratio")).toBe("16 / 10");
    expect(decl(rule(".v-home-card > .v-thumb"), "width")).toBe("100%");
    const card = rule(".v-home-card");
    expect(decl(card, "background")).toBe("var(--paper)");
    expect(decl(card, "box-shadow")).toBe("var(--sh-1), inset 0 0 0 1px var(--line)");
    expect(decl(rule(".v-home-card:hover"), "background")).toBe("var(--fill)");
    expect(decl(rule(".v-home-card:hover"), "box-shadow")).toBe("var(--sh-2)");
    expect(decl(rule(".v-home-card:active"), "background")).toBe("var(--fill-on)");
    expect(decl(rule(".v-home-card .d"), "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(rule(".v-home-card .d .m"), "font-family")).toBe("var(--mono)");
    expect(decl(rule(".v-home-card:is(:hover, :active) .d"), "color")).toBe("var(--ink-2)");
    expect(decl(rule(".v-home-tag--draft"), "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
  });

  it("Recent table: 32 px rows with a hairline between, mono tabular Source and Last opened, right-aligned time", () => {
    const tr = rule(".v-home-tr");
    expect(decl(tr, "height")).toBe("32px");
    expect(decl(tr, "display")).toBe("grid");
    expect(decl(tr, "grid-template-columns")?.split(/\s(?![^(]*\))/)).toHaveLength(6);
    expect(decl(rule(".v-home-tr + .v-home-tr"), "border-top")).toBe("1px solid var(--line)");
    const cells = rule(".v-home-tr :is(.src, .when)");
    expect(decl(cells, "font")).toBe("var(--fw-regular) 11px / 16px var(--mono)");
    expect(decl(cells, "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(rule(".v-home-tr .when"), "text-align")).toBe("right");
    expect(decl(rule(":is(a, button).v-home-tr:hover"), "background")).toBe("var(--fill-hover)");
  });

  it("Start something new and the empty folder: cards on paper with a muted line, a dashed empty box", () => {
    expect(decl(rule(".v-home-start"), "grid-template-columns")).toBe("repeat(auto-fill, minmax(180px, 1fr))");
    expect(decl(rule(".v-home-new"), "box-shadow")).toBe("var(--sh-1), inset 0 0 0 1px var(--line)");
    expect(decl(rule(".v-home-new .d, .v-home-add .d"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-home-new:hover"), "background")).toBe("var(--fill)");
    expect(decl(rule(".v-home-empty"), "border")).toBe("1.5px dashed var(--line-strong)");
  });

  it("pressed rows and buttons step muted text up to ink-2 (muted on fill-on is under 4.5:1)", () => {
    expect(decl(rule(".v-home-nav .v-li:active :is(.r, > svg), .v-home-nav .v-li--dim:active"), "color")).toBe("var(--ink-2)");
    expect(decl(rule(":is(.v-home-sort, .v-home-ctx):active :is(.m, .n)"), "color")).toBe("var(--ink-2)");
    expect(decl(rule(":is(a, button).v-home-tr:is(:hover, :active) :is(.src, .when)"), "color")).toBe("var(--ink-2)");
  });

  it("every colour token the Home section reads is defined in light, .e-dark and .e-neutral", () => {
    const start = read("sheets.css").indexOf(".v-home {");
    const home = read("sheets.css").slice(start);
    expect(start).toBeGreaterThan(0);
    const colourTokens = [...used(home)].filter((n) => /^(#|rgba?\()/.test(light.match(new RegExp(`${n}:\\s*([^;]+);`))?.[1] ?? ""));
    expect(colourTokens.length).toBeGreaterThan(10);
    for (const n of colourTokens) {
      expect(names(eDark).has(n), `${n} in .e-dark`).toBe(true);
      expect(names(eNeutral).has(n), `${n} in .e-neutral`).toBe(true);
    }
  });

  it("Home text reads at 4.5:1 on paper and raised in light, the dark block, .e-dark and Neutral light", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const c = (t: string) => colour(theme, t);
      const selSoft = over(c("--sel-soft"), c("--paper"));
      const live = over(c("--live"), c("--raised"), 0.1);
      const ratios: Record<string, number> = {
        name: contrast(c("--ink"), c("--paper")),
        metaOnPaper: contrast(c("--muted"), c("--paper")),
        metaOnRaised: contrast(c("--muted"), c("--raised")),
        nameOnRaised: contrast(c("--ink"), c("--raised")),
        liveLabel: contrast(c("--live-text"), live),
        navOn: contrast(c("--ink"), c("--fill")),
        navHover: contrast(c("--ink"), c("--fill-hover")),
        navPress: contrast(c("--ink"), c("--fill-on")),
        navPressCount: contrast(c("--ink-2"), c("--fill-on")),
        buttonPressAside: contrast(c("--ink-2"), c("--fill-on")),
        dropPanelLine: contrast(c("--sel-text"), selSoft),
        countOnRow: contrast(c("--muted"), c("--fill")),
        dropRow: contrast(c("--sel-text"), selSoft),
        cardHover: contrast(c("--ink"), c("--fill")),
        cardHoverMeta: contrast(c("--ink-2"), c("--fill")),
        cardPressMeta: contrast(c("--ink-2"), c("--fill-on")),
        tag: contrast(c("--ink-2"), c("--fill")),
        rowHoverMeta: contrast(c("--ink-2"), c("--fill-hover")),
        fix: contrast(c("--sel-text"), c("--raised")),
        searchPlaceholder: contrast(c("--muted"), c("--fill")),
      };
      for (const [what, ratio] of Object.entries(ratios)) expect(ratio, `${name} ${what}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("nothing animates: sections, filters, the copied state and a selected step change at once", () => {
    expect(css).not.toMatch(/\b(?:transition|animation)\s*:/);
    expect(css).not.toMatch(/@keyframes/);
  });
});
