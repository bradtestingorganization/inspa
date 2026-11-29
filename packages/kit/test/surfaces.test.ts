// Surfaces (#462, #313): @inspa/kit/surfaces.css draws the v2 editor's popover (SF-2) and banners (SF-6) with the master
// doc's sizes (project/editor2.css, "banners, toasts, menus"; E12 Surfaces), on the inspa tokens only, with text at
// 4.5:1 in light, the OS dark block and .e-dark. Only the popover's open and close move (docs/polish.md, "Menus,
// popovers"), and only without reduced motion. Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { block, colour, contrast, dark, decl, eDark, eNeutral, kit, light, over, read, ruleOf, tokenProblems, tokens } from "./css";

const css = read("surfaces.css");
const rule = ruleOf(css);
const THEMES = { light, dark, ".e-dark": eDark, ".e-neutral": eNeutral };

describe("@inspa/kit surfaces (#462)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./surfaces.css"]).toBe("./surfaces.css");
    expect(pkg.files).toContain("surfaces.css");
  });

  it("popover (SF-2): 12 px radius, 14 px padding, sh-3, a 10 px column of 12.5 / 18 px ink-2 on the floating ground", () => {
    const p = rule(".v-pop");
    expect(decl(p, "box-sizing")).toBe("border-box");
    expect(decl(p, "display")).toBe("flex");
    expect(decl(p, "flex-direction")).toBe("column");
    expect(decl(p, "gap")).toBe("10px");
    expect(decl(p, "padding")).toBe("var(--pad-panel)");
    expect(tokens).toMatch(/--pad-panel:\s*14px;/);
    expect(decl(p, "border-radius")).toBe("var(--r-4)");
    expect(tokens).toMatch(/--r-4:\s*12px;/);
    expect(decl(p, "box-shadow")).toBe("var(--sh-3)");
    expect(decl(p, "color")).toBe("var(--ink-2)");
    expect(decl(p, "font")).toBe("var(--fw-regular) 12.5px / var(--lh-ui) var(--sans)");
    expect(tokens).toMatch(/--lh-ui:\s*18px;/);
    // --float is paper in light (the doc's ground) and one step lighter in dark (#367).
    expect(decl(p, "background")).toBe("var(--float)");
    expect(light).toMatch(/--float:\s*var\(--paper\);/);
    const t = rule(".v-pop .t");
    expect(decl(t, "color")).toBe("var(--ink)");
    expect(decl(t, "font-size")).toBe("var(--fs-ui)");
    expect(tokens).toMatch(/--fs-ui:\s*13px;/);
    expect(decl(t, "font-weight")).toBe("var(--fw-semibold)");
  });

  it("banner (SF-6): a 34 px pill, 14 px in on the left and 6 px before its buttons, 12 px semibold, sh-2; buttons are 24 px pills", () => {
    const b = rule(".v-banner");
    expect(decl(b, "display")).toBe("inline-flex");
    expect(decl(b, "align-items")).toBe("center");
    expect(decl(b, "gap")).toBe("10px");
    expect(decl(b, "height")).toBe("34px");
    expect(decl(b, "box-sizing")).toBe("border-box");
    expect(decl(b, "padding")).toBe("0 6px 0 14px");
    expect(decl(rule(".v-banner:not(:has(> button))"), "padding-right")).toBe("14px");
    expect(decl(b, "border-radius")).toBe("var(--r-pill)");
    expect(decl(b, "box-shadow")).toBe("var(--sh-2)");
    expect(decl(b, "font")).toBe("var(--fw-semibold) var(--fs-small) / var(--lh-small) var(--sans)");
    expect(tokens).toMatch(/--fs-small:\s*12px;/);
    expect(decl(b, "white-space")).toBe("nowrap");
    const btn = rule(".v-banner > button");
    expect(decl(btn, "height")).toBe("24px");
    expect(decl(btn, "border-radius")).toBe("var(--r-pill)");
    expect(decl(btn, "border")).toBe("0");
    expect(decl(rule(".v-banner > button:hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".v-banner > button:active"), "background")).toBe("var(--fill-on)");
    expect(decl(rule(".v-banner > button.p"), "background")).toBe("var(--ink)");
    expect(decl(rule(".v-banner > button.p"), "color")).toBe("var(--on-ink)");
    expect(decl(rule(".v-banner > button:focus-visible"), "box-shadow")).toBe("var(--focus-ring)");
  });

  it("banner kinds: live on the live green, err a danger ring on paper, quiet ink-2 on paper", () => {
    const live = rule(".v-banner--live");
    expect(decl(live, "background")).toBe("var(--live-text)");
    expect(decl(live, "color")).toBe("var(--on-ink)");
    const err = rule(".v-banner--err");
    expect(decl(err, "background")).toBe("var(--paper)");
    expect(decl(err, "color")).toBe("var(--danger)");
    expect(decl(err, "box-shadow")).toBe("var(--sh-2), inset 0 0 0 1.5px var(--danger)");
    const quiet = rule(".v-banner--quiet");
    expect(decl(quiet, "background")).toBe("var(--paper)");
    expect(decl(quiet, "color")).toBe("var(--ink-2)");
    expect(decl(rule(".v-banner--live > button"), "background")).toBe("color-mix(in srgb, var(--ink) 14%, transparent)");
    expect(decl(rule(".v-banner--live > button"), "color")).toBe("var(--on-ink)");
    expect(decl(rule(".v-banner--live > button:hover"), "background")).toBe("color-mix(in srgb, var(--ink) 22%, transparent)");
    expect(decl(rule(".v-banner--live > button:active"), "background")).toBe("color-mix(in srgb, var(--ink) 30%, transparent)");
  });

  it("text reads at 4.5:1 in light, the dark block and .e-dark: popover, every banner and every banner button", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const c = (t: string) => colour(theme, t);
      const liveBtn = (alpha: number) => over(c("--ink"), c("--live-text"), alpha);
      const ratios: Record<string, number> = {
        popBody: contrast(c("--ink-2"), c("--float")),
        popTitle: contrast(c("--ink"), c("--float")),
        live: contrast(c("--on-ink"), c("--live-text")),
        liveButton: contrast(c("--on-ink"), liveBtn(0.14)),
        liveButtonHover: contrast(c("--on-ink"), liveBtn(0.22)),
        liveButtonPress: contrast(c("--on-ink"), liveBtn(0.3)),
        err: contrast(c("--danger"), c("--paper")),
        quiet: contrast(c("--ink-2"), c("--paper")),
        button: contrast(c("--ink"), c("--fill")),
        buttonHover: contrast(c("--ink"), c("--fill-hover")),
        buttonPress: contrast(c("--ink"), c("--fill-on")),
        primary: contrast(c("--on-ink"), c("--ink")),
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

  it("motion: the popover scales .97 and fades in 80 ms ease-out, out on the exit curve, only without reduced motion", () => {
    const pose = rule(".v-pop:is([data-starting-style], [data-ending-style])");
    expect(decl(pose, "opacity")).toBe("0");
    expect(decl(pose, "transform")).toBe("scale(0.97)");
    expect(decl(rule(".v-pop"), "transform-origin")).toBe("var(--transform-origin, top left)");
    const motion = block(css, "@media (prefers-reduced-motion: no-preference) {");
    const inner = ruleOf(motion);
    expect(decl(inner(".v-pop"), "transition")).toBe("transform var(--dur-1) var(--ease-out), opacity var(--dur-1) var(--ease-out)");
    expect(decl(inner(".v-pop[data-ending-style]"), "transition")).toBe("transform var(--dur-1) var(--ease-exit), opacity var(--dur-1) var(--ease-exit)");
    expect(tokens).toMatch(/--dur-1:\s*80ms;/);
    // Every transition is inside that block, only transform and opacity move, no keyframes; banners never move.
    const outside = css.replace(`@media (prefers-reduced-motion: no-preference) {${motion}}`, "");
    expect(outside).not.toMatch(/\b(?:transition|animation)\s*:/);
    for (const t of motion.matchAll(/transition:\s*([^;]+);/g)) {
      for (const part of t[1]!.split(",")) expect(part.trim().split(/\s+/)[0]).toMatch(/^(transform|opacity)$/);
    }
    expect(motion).not.toMatch(/v-banner/);
    expect(css).not.toMatch(/@keyframes/);
  });
});
