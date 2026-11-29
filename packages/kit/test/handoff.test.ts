// Send to dev sheet body (#691): @inspa/kit/handoff.css draws what goes inside the large sheet that the Send to dev
// button opens (SH-17, E12 SF-1 Large), on the inspa tokens only, with text at 4.5:1 in light, the OS dark block and
// .e-dark. Only the before and after / changes swap moves (120 ms, opacity). Parses the stylesheet: vitest stubs CSS.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { block, colour, contrast, dark, decl, eDark, eNeutral, kit, light, over, read, ruleOf, tokenProblems } from "./css";

const css = read("handoff.css");
const rule = ruleOf(css);
const THEMES = { light, dark, ".e-dark": eDark, ".e-neutral": eNeutral };

describe("@inspa/kit handoff (#691)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./handoff.css"]).toBe("./handoff.css");
    expect(pkg.files).toContain("handoff.css");
  });

  it("three columns: 280 / fluid / 300 with hairline dividers; two columns under a 1280 px window", () => {
    const body = rule(".v-sd");
    expect(decl(body, "display")).toBe("grid");
    expect(decl(body, "grid-template-columns")).toBe("280px minmax(0, 1fr) 300px");
    expect(decl(rule(".e-sheet-b.v-sd"), "padding")).toBe("0");
    expect(decl(rule(".v-sd-list"), "border-right")).toBe("1px solid var(--line)");
    expect(decl(rule(".v-sd-side"), "border-left")).toBe("1px solid var(--line)");
    const narrow = block(css, "@media (max-width: 1279px) {");
    const n = ruleOf(narrow);
    expect(decl(n(".v-sd, .e-sheet-b.v-sd"), "grid-template-columns")).toBe("280px minmax(0, 1fr)");
    expect(decl(n(".v-sd-side"), "grid-column")).toBe("2");
    expect(decl(n(".v-sd-side"), "border-top")).toBe("1px solid var(--line)");
  });

  it("change rows: 14 px checkbox (ink on, line-strong ring off), 13 px semibold title, 12 px muted tabular meta", () => {
    const box = rule(".v-sd-box");
    expect(decl(box, "width")).toBe("14px");
    expect(decl(box, "height")).toBe("14px");
    expect(decl(box, "background")).toBe("var(--ink)");
    expect(decl(rule(".v-sd-chg--off .v-sd-box, .v-sd-box--off"), "box-shadow")).toBe("inset 0 0 0 1.5px var(--line-strong)");
    expect(decl(rule(".v-sd-chg .tx b"), "font")).toBe("var(--fw-semibold) var(--fs-ui) / var(--lh-ui) var(--sans)");
    const m = rule(".v-sd-chg .m");
    expect(decl(m, "color")).toBe("var(--muted)");
    expect(decl(m, "font")).toBe("var(--fw-regular) var(--fs-small) / var(--lh-small) var(--sans)");
    expect(decl(m, "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(rule(".v-sd-chg:is(.v-sd-chg--on, [aria-current=\"true\"])"), "background")).toBe("var(--fill)");
    expect(decl(rule(".v-sd-chg--off .tx"), "color")).toBe("var(--muted)");
  });

  it("Behaviour change flag is amber: warn text on warn-soft with a warn dot (SH-17's signal)", () => {
    const f = rule(".v-sd-flag");
    expect(decl(f, "background")).toBe("var(--warn-soft)");
    expect(decl(f, "color")).toBe("var(--warn-text)");
    expect(decl(rule(".v-sd-flag::before"), "background")).toBe("var(--warn)");
  });

  it("detail: before and after in two equal columns on --white with the frame shadow; the diff is a .v-code", () => {
    expect(decl(rule(".v-sd-ba"), "grid-template-columns")).toBe("minmax(0, 1fr) minmax(0, 1fr)");
    const shot = rule(".v-sd-shot");
    expect(decl(shot, "background")).toBe("var(--white)");
    expect(decl(shot, "box-shadow")).toMatch(/^var\(--sh-1\)/);
    expect(decl(rule(".v-sd-detail .v-code"), "margin")).toBe("0");
  });

  it("right column: summary 12.5 / 18 ink-2, checks grid with ok/warn/danger, full-width primary in ink, a disabled state", () => {
    const s = rule(".v-sd-sum");
    expect(decl(s, "color")).toBe("var(--ink-2)");
    expect(decl(s, "font")).toBe("var(--fw-regular) 12.5px / 18px var(--sans)");
    expect(decl(rule(".v-sd-kv"), "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(rule(".v-sd-kv .ok"), "color")).toBe("var(--ok-text)");
    expect(decl(rule(".v-sd-kv .warn"), "color")).toBe("var(--warn-text)");
    expect(decl(rule(".v-sd-kv .danger"), "color")).toBe("var(--danger)");
    expect(decl(rule(".v-sd-fail"), "color")).toBe("var(--danger)");
    const go = rule(".v-sd-go");
    expect(decl(go, "width")).toBe("100%");
    expect(decl(go, "background")).toBe("var(--ink)");
    expect(decl(go, "color")).toBe("var(--on-ink)");
    expect(decl(rule('.v-sd-go:disabled, .v-sd-go[aria-disabled="true"]'), "background")).toBe("var(--fill)");
    expect(decl(rule(".v-sd[data-sending] .v-sd-list"), "pointer-events")).toBe("none");
  });

  it("flag, diff add/remove, meta and the failing line read at 4.5:1 in light, OS dark, .e-dark and Neutral light", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const c = (t: string) => colour(theme, t);
      const paper = c("--paper");
      const ratios: Record<string, number> = {
        flag: contrast(c("--warn-text"), over(c("--warn-soft"), paper)),
        flagOnFill: contrast(c("--warn-text"), over(c("--warn-soft"), c("--fill"))),
        diffAdd: contrast(c("--code-add"), c("--code-bg")),
        diffDel: contrast(c("--code-del"), c("--code-bg")),
        diffInk: contrast(c("--code-ink"), c("--code-bg")),
        meta: contrast(c("--muted"), paper),
        metaOn: contrast(c("--muted"), c("--fill")),
        metaHover: contrast(c("--muted"), c("--fill-hover")),
        title: contrast(c("--ink"), c("--fill")),
        summary: contrast(c("--ink-2"), paper),
        ok: contrast(c("--ok-text"), paper),
        warn: contrast(c("--warn-text"), paper),
        danger: contrast(c("--danger"), paper),
        primary: contrast(c("--on-ink"), c("--ink")),
        primaryHover: contrast(c("--on-ink"), c("--ink-2")),
        disabled: contrast(c("--muted"), c("--fill")),
        link: contrast(c("--ink-2"), c("--fill")),
      };
      for (const [what, ratio] of Object.entries(ratios)) expect(ratio, `${name} ${what}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("uses only the inspa tokens: no literal colour anywhere", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(/);
    expect(css).not.toMatch(/(?<![-\w])(?:white|black)(?![-\w])/);
  });

  it("every token it reads is an inspa token, and every one that turns dark turns dark under .e-dark too", () => {
    expect(tokenProblems(css, [])).toEqual([]);
  });

  it("motion: only the tab crossfade, 120 ms opacity, under prefers-reduced-motion: no-preference", () => {
    const motion = block(css, "@media (prefers-reduced-motion: no-preference) {");
    expect(motion).toMatch(/\.v-sd-pane\s*\{\s*animation:\s*v-sd-in 120ms/);
    expect(block(motion, "@keyframes v-sd-in {")).not.toMatch(/transform|width|height|top|left/);
    const outside = css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*$/, "");
    expect(outside).not.toMatch(/\b(?:transition|animation)\s*:/);
    expect(outside).not.toMatch(/@keyframes/);
  });
});
