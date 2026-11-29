// Sheet bodies (#636, #313): @inspa/kit/sheets.css draws what goes inside the Settings sheet (C10, CM-8; E12 SF-1
// Medium) and the History panel (E12 SF-10) with the master doc's sizes (the C10 Connections and E12 Surfaces boards
// on project/editor2.css), on the inspa tokens only, with text at 4.5:1 in light, the OS dark block and .e-dark.
// Nothing here moves (the sheet's rise is islands.css's). Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { colour, contrast, dark, decl, eDark, eNeutral, kit, light, over, read, ruleOf, tokenProblems, tokens } from "./css";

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

  it("nothing animates: sections, filters, the copied state and a selected step change at once", () => {
    expect(css).not.toMatch(/\b(?:transition|animation)\s*:/);
    expect(css).not.toMatch(/@keyframes/);
  });
});
