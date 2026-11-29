// The options set (#608): @inspa/kit/options.css draws E11 RN-8 (option headers, the pick bar, Compare's slider),
// E04 FR-9 (the Rejected chip and the 60% frame, with the vote's reasons) and FR-3 (the Sample tag and "Fill with
// sample data"), on the inspa tokens only, in light, dark, `.e-dark` and Neutral light. Parses the stylesheet: vitest
// stubs CSS imports. RN-9's landed wash is canvas.css's .k-landed (canvas.test.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { colour, contrast, dark, decl, eDark, eNeutral, kit, light, over, read, rules, ruleOf, tokenProblems } from "./css";

const css = read("options.css");
const rule = ruleOf(css);
const THEMES = { light, dark, ".e-dark": eDark, ".e-neutral": eNeutral };
const runs = ruleOf(read("runs.css"));
const canvas = read("canvas.css");

describe("@inspa/kit options set (#608)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as {
      exports: Record<string, string>;
      files: string[];
    };
    expect(pkg.exports["./options.css"]).toBe("./options.css");
    expect(pkg.files).toContain("options.css");
  });

  it("RN-8 header: the letter on a 20 px ink square (a pill when wider), the agent in plain ink, votes in mono tabular", () => {
    const opt = rule(".v-fh .v-opt");
    expect(decl(opt, "height")).toBe("20px");
    expect(decl(opt, "min-width")).toBe("20px");
    expect(decl(opt, "background")).toBe("var(--ink)");
    expect(decl(opt, "color")).toBe("var(--on-ink)");
    expect(decl(opt, "font")).toBe("var(--fw-semibold) var(--fs-label) / 1 var(--sans)");
    // It fits the 22 px header row (frames.css .v-fh).
    expect(decl(ruleOf(read("frames.css"))(".v-fh, .e-fh"), "height")).toBe("22px");
    expect(decl(rule(".v-fh .v-agent"), "color")).toBe("var(--ink)");
    expect(decl(rule(".v-fh .v-agent .w"), "color")).toBe("var(--muted)");
    const votes = rule(".v-chip--votes");
    expect(decl(votes, "font-family")).toBe("var(--mono)");
    expect(decl(votes, "font-variant-numeric")).toBe("tabular-nums");
  });

  it("RN-8 pick bar: .v-act buttons 6 px apart; .v-act stays runs.css's 24 px button, not forked here", () => {
    const pick = rule(".v-pick");
    expect(decl(pick, "display")).toBe("flex");
    expect(decl(pick, "gap")).toBe("6px");
    expect(decl(runs(".v-act"), "height")).toBe("24px");
    expect(decl(runs(".v-act--primary"), "background")).toBe("var(--ink)");
    expect([...rules(css).keys()].some((sel) => /\.v-act/.test(sel))).toBe(false);
  });

  it("RN-8 Compare slider: --split 0..1 places the bar and clips the after layer; 2 px --sel bar, 24 px grab, at screen size", () => {
    const box = rule(".v-compare");
    expect(decl(box, "--v-at")).toBe("calc(var(--split, 0.5) * 100%)");
    expect(decl(box, "--v-px")).toBe("calc(1px / var(--k-zoom, 1))");
    expect(decl(box, "inset")).toBe("0");
    expect(decl(rule(".v-compare > .after"), "clip-path")).toBe("inset(0 0 0 var(--v-at))");
    const bar = rule(".v-compare > .bar");
    expect(decl(bar, "left")).toBe("var(--v-at)");
    expect(decl(bar, "width")).toBe("calc(2 * var(--v-px))");
    expect(decl(bar, "background")).toBe("var(--sel)");
    const grab = rule(".v-compare .grab");
    expect(decl(grab, "width")).toBe("calc(24 * var(--v-px))");
    expect(decl(grab, "height")).toBe("calc(24 * var(--v-px))");
    expect(decl(grab, "cursor")).toBe("ew-resize");
    expect(decl(rule(".v-compare .grab:focus-visible"), "box-shadow")).toMatch(/var\(--focus-ring\)/);
    expect(decl(rule(".v-compare > .lb"), "height")).toBe("20px");
    // No JS in the kit for it: only the custom property.
    expect(css).not.toMatch(/--split\s*:/);
  });

  it("FR-9 Rejected: the frame at 0.6, the header never dimmed, the reasons one truncating muted line", () => {
    expect(decl(rule('.v-frame--rejected, [data-option="rejected"]'), "opacity")).toBe("0.6");
    for (const [sel, body] of rules(css)) if (/\.v-fh|\.v-chip/.test(sel)) expect(decl(body, "opacity"), sel).toBeUndefined();
    // #535's base .v-frame is not redefined here.
    expect(rules(css).has(".v-frame")).toBe(false);
    const chip = rule(".v-chip--rejected");
    expect(decl(chip, "color")).toBe("var(--ink-2)");
    const why = rule(".v-why");
    expect(decl(why, "white-space")).toBe("nowrap");
    expect(decl(why, "text-overflow")).toBe("ellipsis");
    expect(decl(why, "color")).toBe("var(--muted)");
  });

  it("FR-3 Sample: a 16 px tag that sits in the 22 px state chip and on a state-menu row; the empty card on E04's geometry", () => {
    const tag = rule(".v-sample");
    expect(decl(tag, "height")).toBe("16px");
    expect(rules(css).has(".v-chip .v-sample")).toBe(true);
    expect(rules(css).has(".v-li .v-sample")).toBe(true);
    const empty = rule(".v-empty");
    expect(decl(empty, "left")).toBe("14px");
    expect(decl(empty, "right")).toBe("14px");
    expect(decl(empty, "padding")).toBe("12px");
    expect(decl(empty, "background")).toBe("var(--paper)");
    expect(decl(empty, "box-shadow")).toBe("var(--sh-2)");
  });

  it("tokens only: no literal colours, every token defined in light, dark, .e-dark and Neutral light", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/rgba?\(/);
    expect(tokenProblems(css, ["--split", "--k-zoom", "--v-px", "--v-at"])).toEqual([]);
  });

  it("text contrast at least 4.5:1 in every theme, the rejected header included (it is not dimmed)", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const paper = colour(theme, "--paper");
      const chipGround = over(colour(theme, "--paper"), colour(theme, "--canvas"), 0.78);
      const pairs = {
        letter: contrast(colour(theme, "--on-ink"), colour(theme, "--ink")),
        agent: contrast(colour(theme, "--ink"), colour(theme, "--canvas")),
        writing: contrast(colour(theme, "--muted"), colour(theme, "--canvas")),
        votes: contrast(colour(theme, "--ink-2"), chipGround),
        rejected: contrast(colour(theme, "--ink-2"), over(colour(theme, "--fill"), paper)),
        why: contrast(colour(theme, "--muted"), colour(theme, "--canvas")),
        whyOnPaper: contrast(colour(theme, "--muted"), paper),
        sample: contrast(colour(theme, "--ink-2"), paper),
        label: contrast(colour(theme, "--ink-2"), paper),
        empty: contrast(colour(theme, "--ink-2"), paper),
      };
      for (const [pair, ratio] of Object.entries(pairs)) expect(ratio, `${name} ${pair}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("RN-9 is canvas.css's .k-landed, reused: one 600 ms wash, once; no second wash here", () => {
    expect(css).not.toMatch(/k-landed|k-settle|animation/);
    expect(canvas).toMatch(/\.k-landed::after \{ animation: k-settle var\(--dur-settle\) var\(--ease-out\) both; \}/);
    expect(light).toMatch(/--dur-settle: 600ms;/);
    expect(canvas).toMatch(/@keyframes k-settle \{ from \{ opacity: 1; \} to \{ opacity: 0; \} \}/);
  });
});
