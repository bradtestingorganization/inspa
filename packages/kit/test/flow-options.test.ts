// Flow-level options (#768): @inspa/kit/flow-options.css draws PANEL-Actions P1-2 (×3 on a whole flow: option rows of
// frames, the vote cluster, the Options panel with Compare, live Votes, Mix and match and Keep the mix) and E15 RN-13
// (the option's numbers), on the inspa tokens only, in light, dark, `.e-dark` and Neutral light. Parses the stylesheet:
// vitest stubs CSS imports. The motion is canvas.css's .k-option-in / .k-option-out, reused (asserted here and in
// e2e/kit-flow-options.spec.ts in a real browser).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { colour, contrast, dark, decl, eDark, eNeutral, kit, light, over, read, rules, ruleOf, tokenProblems } from "./css";

const css = read("flow-options.css");
const rule = ruleOf(css);
const THEMES = { light, dark, ".e-dark": eDark, ".e-neutral": eNeutral };
const canvas = read("canvas.css");

describe("@inspa/kit flow-level options (#768)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as {
      exports: Record<string, string>;
      files: string[];
    };
    expect(pkg.exports["./flow-options.css"]).toBe("./flow-options.css");
    expect(pkg.files).toContain("flow-options.css");
  });

  it("P1-2 set header: the flow chip's row, the ask in ink-2, '×3, flow level' in mono tabular", () => {
    expect(decl(rule(".v-flowask"), "display")).toBe("flex");
    expect(decl(rule(".v-flowask .ask"), "color")).toBe("var(--ink-2)");
    const x = rule(".v-flowask .x");
    expect(decl(x, "font-family")).toBe("var(--mono)");
    expect(decl(x, "font-variant-numeric")).toBe("tabular-nums");
  });

  it("P1-2 option row: header across, frames then the vote cluster; hover and picked outline in --sel with no transition", () => {
    const row = rule(".v-optrow");
    expect(decl(row, "display")).toBe("grid");
    expect(decl(rule(".v-optrow > .v-fh"), "grid-column")).toBe("1 / -1");
    expect(decl(rule(".v-optrow > .v-optvote"), "grid-column")).toBe("2");
    expect(decl(rule('.v-optrow:hover, .v-optrow:is(.v-optrow--picked, [aria-current="true"])'), "box-shadow")).toBe(
      "inset 0 0 0 1.5px var(--sel)",
    );
    expect(css).not.toMatch(/transition|animation/);
    expect(decl(rule(".v-optrow:focus-visible"), "box-shadow")).toBe("var(--focus-ring)");
    // The frames are joined by the connector kit: .v-ch and .v-head placed inside a 32 px link.
    expect(decl(rule(".v-optlink"), "width")).toBe("32px");
    expect(rules(css).has(".v-optlink > .v-ch")).toBe(true);
    expect(rules(css).has(".v-optlink > .v-head")).toBe(true);
    // A writing row is canvas.css's breathing skeletons with the aura, reused, not redrawn.
    expect(canvas).toMatch(/\.k-skel \{ animation: k-breathe/);
    expect([...rules(css).keys()].some((sel) => /\.k-(skel|agent|generating)/.test(sel))).toBe(false);
  });

  it("RN-13 metrics and every count are mono with tabular figures; an issue is --warn-text", () => {
    for (const sel of [".v-optmet", ".v-vote .n", ".v-flowask .x"]) expect(decl(rule(sel), "font-variant-numeric"), sel).toBe("tabular-nums");
    expect(decl(rule(".v-optmet"), "font")).toMatch(/var\(--mono\)$/);
    expect(decl(rule(".v-vote .n"), "font")).toMatch(/var\(--mono\)$/);
    expect(decl(rule(".v-optmet .bad"), "color")).toBe("var(--warn-text)");
  });

  it("Votes: a 4 px track, the bar --v-share wide, --sel for the leader and --muted otherwise", () => {
    expect(decl(rule(".v-votes"), "display")).toBe("grid");
    expect(decl(rule(".v-vote .bar"), "height")).toBe("4px");
    expect(decl(rule(".v-vote .bar"), "background")).toBe("var(--fill-on)");
    const bar = rule(".v-vote .bar > i");
    expect(decl(bar, "width")).toBe("calc(var(--v-share, 0) * 100%)");
    expect(decl(bar, "background")).toBe("var(--muted)");
    expect(decl(rule(".v-vote--lead .bar > i"), "background")).toBe("var(--sel)");
    // The reason line is options.css's .v-why, placed under the bar, not redefined.
    expect(rules(css).has(".v-why")).toBe(false);
    expect(decl(rule(".v-votes > .v-why"), "grid-column")).toBe("2 / -1");
  });

  it("panel targets are 28 px (SY-2) and every control shows the kit focus ring", () => {
    expect(decl(rule(".v-cmp > button"), "height")).toBe("28px");
    expect(decl(rule(".v-mixf"), "height")).toBe("28px");
    expect(decl(rule(".v-keep > .v-act"), "height")).toBe("28px");
    expect(decl(rule(".v-keep > .v-act"), "width")).toBe("100%");
    expect(decl(rule(".v-cmp > button:focus-visible"), "box-shadow")).toBe("var(--focus-ring)");
    expect(decl(rule('.v-mixf:is([aria-expanded="true"], :focus-visible)'), "box-shadow")).toBe("var(--focus-ring)");
    // Pick and Keep are runs.css's .v-act, which has the ring already.
    expect(decl(ruleOf(read("runs.css"))(".v-act:focus-visible"), "box-shadow")).toBe("var(--focus-ring)");
    expect(decl(rule('.v-cmp > button:is(.on, [aria-selected="true"])'), "background")).toBe("var(--paper)");
  });

  it("tokens only: no literal colours, every token defined in light, dark, .e-dark and Neutral light", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/rgba?\(/);
    expect(tokenProblems(css, ["--v-share"])).toEqual([]);
  });

  it("text contrast at least 4.5:1 in every theme", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const paper = colour(theme, "--paper");
      const fill = over(colour(theme, "--fill"), paper);
      const canvasGround = colour(theme, "--canvas");
      const pairs = {
        ask: contrast(colour(theme, "--ink-2"), canvasGround),
        summary: contrast(colour(theme, "--muted"), canvasGround),
        metrics: contrast(colour(theme, "--ink-2"), canvasGround),
        issue: contrast(colour(theme, "--warn-text"), canvasGround),
        from: contrast(colour(theme, "--ink-2"), paper),
        panelCount: contrast(colour(theme, "--muted"), paper),
        tab: contrast(colour(theme, "--ink-2"), fill),
        tabOn: contrast(colour(theme, "--ink"), paper),
        letter: contrast(colour(theme, "--ink"), fill),
        leadLetter: contrast(colour(theme, "--on-ink"), colour(theme, "--ink")),
        count: contrast(colour(theme, "--ink-2"), paper),
        mixKey: contrast(colour(theme, "--muted"), paper),
        mixField: contrast(colour(theme, "--ink"), fill),
        note: contrast(colour(theme, "--muted"), paper),
      };
      for (const [pair, ratio] of Object.entries(pairs)) expect(ratio, `${name} ${pair}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("POL-Motion: rows arrive --stagger (40 ms) apart and losers fold, through canvas.css's .k-option-in/-out, reduced motion still", () => {
    expect(canvas).toMatch(/\.k-option-in \{ animation: k-rise var\(--dur-3\) var\(--ease-out\) calc\(var\(--k-i, 0\) \* var\(--stagger, 40ms\)\) both; \}/);
    expect(light).toMatch(/--stagger: 40ms;/);
    const motion = canvas.slice(canvas.indexOf("@media (prefers-reduced-motion: no-preference)"));
    expect(motion).toMatch(/\.k-option-out \{ animation: k-fold/);
  });
});
