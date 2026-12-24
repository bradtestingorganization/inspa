// Overlay marks (#519, #313 SY-7 slice 2): @inspa/kit/overlay.css draws every E06 overlay mark canvas.css does not
// (OV-4 multi-selection, OV-6 gap stripes, OV-7 edge bars and the size readout, OV-8 the insertion line, OV-9 the text
// box and caret, OV-10 the component boundary and its dim, OV-11 the lock mark, OV-12 sketch marks, OV-13 guides) and
// OV-3's label crossfade, with E06's sizes, one device pixel wide at any zoom, on the inspa tokens only, with chip text
// at 4.5:1 in light, the OS dark block and .e-dark. Only the chip's label moves. Parses the stylesheet: vitest stubs
// CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { block, colour, contrast, dark, decl, eDark, kit, light, over, read, rules, ruleOf, tokenProblems } from "./css";

const css = read("overlay.css");
const top = rules(css);
const rule = ruleOf(css);
const canvas = ruleOf(read("canvas.css"));
const noPref = block(css, "@media (prefers-reduced-motion: no-preference) {");
const THEMES = { light, dark, ".e-dark": eDark };
/** canvas.css's own custom properties, which this file reads and sets (the --k-px / --k-color contract). */
const LOCAL = ["--k-px", "--k-zoom", "--k-color"];
/** "--white, the canvas kit's colours and Studio's type, space and shape are the same in both themes" (tokens.css,
 * above its dark block): pink and the person colours are canvas-kit colours, so they have no dark value by design. */
const CANVAS_KIT_COLOURS = ["--measure", "--measure-soft", "--person-1", "--person-2", "--person-3", "--person-4"];
/** A length at zoom 1, so `calc(4 * var(--k-px))` reads 4px. */
const atZoom1 = (v: string | undefined) => (v ?? "").replace(/calc\((-?\d+(?:\.\d+)?) \* var\(--k-px\)\)/g, "$1px").replace(/var\(--k-px\)/g, "1px");

describe("@inspa/kit overlay marks (#519)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./overlay.css"]).toBe("./overlay.css");
    expect(pkg.files).toContain("overlay.css");
  });

  it("every new mark is a canvas kit piece: one device pixel (--k-px), absolute, out of the pointer's way", () => {
    const base = rule(":where(.k-gap, .k-edge, .k-insert, .k-textedit, .k-caret, .k-boundary-clip, .k-boundary, .k-sketch, .k-guide)");
    expect(decl(base, "--k-px")).toBe("calc(1px / var(--k-zoom, 1))");
    expect(decl(base, "position")).toBe("absolute");
    expect(decl(base, "box-sizing")).toBe("border-box");
    expect(decl(base, "pointer-events")).toBe("none");
    // The same contract as canvas.css's, so a mark and the box it sits on agree at every zoom.
    expect(
      decl(
        canvas(":where(.k-sel, .k-selchip, .k-hover, .k-measure, .k-pad, .k-agent, .k-agentchip, .k-landed, .k-undone, .k-cursor, .k-pin, .k-state)"),
        "--k-px",
      ),
    ).toBe(decl(base, "--k-px"));
    // Blue is you; a teammate's mark is their person colour.
    expect(decl(rule(":where(.k-insert, .k-textedit, .k-caret)"), "--k-color")).toBe("var(--sel)");
    for (let n = 1; n <= 4; n++) {
      expect(decl(rule(`:where(.k-insert, .k-textedit, .k-caret)[data-person="${n}"]`), "--k-color")).toBe(`var(--person-${n})`);
    }
  });

  it("OV-3: your own chip's text is --on-sel, and the outgoing label is out of flow and invisible at rest", () => {
    expect(decl(rule(".k-selchip:not([data-person])"), "color")).toBe("var(--on-sel)");
    const out = rule(".k-selchip > .k-label-out");
    expect(decl(out, "position")).toBe("absolute");
    expect(decl(out, "opacity")).toBe("0");
    // canvas.css's chip padding, so the outgoing label sits where the incoming one does.
    expect(decl(canvas(".k-selchip"), "padding")).toBe("0 6px");
    expect(decl(out, "left")).toBe("6px");
    expect(decl(rule(".k-selchip:has(> .k-label-out)"), "overflow")).toBe("hidden");
  });

  it("OV-4: multi-selection boxes hide their handles (E06's 10 px corners, canvas.css) and edge bars", () => {
    expect(decl(rule(".k-sel--multi > :is(i, .k-edge)"), "display")).toBe("none");
    expect(decl(canvas(".k-sel > i"), "width")).toBe("calc(10 * var(--k-px))");
    expect(decl(canvas(".k-sel > i"), "height")).toBe("calc(10 * var(--k-px))");
  });

  it("OV-6: the gap is a 135° --measure stripe at 22% and 8%, 3 px bands; dragging is stronger with a one-pixel edge", () => {
    const stripe = (a: number, b: number) =>
      `repeating-linear-gradient( 135deg, color-mix(in srgb, var(--measure) ${a}%, transparent) 0 calc(3 * var(--k-px)), color-mix(in srgb, var(--measure) ${b}%, transparent) calc(3 * var(--k-px)) calc(6 * var(--k-px)) )`;
    const bg = (sel: string) => decl(rule(sel), "background")?.replace(/\s+/g, " ");
    expect(bg(".k-gap")).toBe(stripe(22, 8));
    expect(bg(".k-gap[data-drag]")).toBe(stripe(36, 14));
    expect(decl(rule(".k-gap[data-drag]"), "box-shadow")).toBe("inset 0 0 0 var(--k-px) var(--measure)");
    expect(decl(rule(".k-pad[data-drag]"), "box-shadow")).toBe("inset 0 0 0 var(--k-px) var(--measure)");
    // Padding bands stay canvas.css's .k-pad.
    expect(decl(canvas(".k-pad"), "background")).toBe("var(--measure-soft)");
  });

  it("OV-7, OV-13: the readout is the measure label (mono, tabular) on a pink deepened 15% toward --ink, in --on-ink", () => {
    const r = rule(".k-measure.k-readout");
    expect(decl(r, "background")).toBe("color-mix(in srgb, var(--measure) 85%, var(--ink))");
    expect(decl(r, "color")).toBe("var(--on-ink)");
    // "W Hug → 160" placed beside a box is one line, never wrapped by its containing block.
    expect(decl(r, "white-space")).toBe("nowrap");
    expect(decl(canvas(".k-measure"), "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(canvas(".k-measure"), "font")).toMatch(/var\(--mono\)$/);
  });

  it("OV-8: a 2 px insertion line with 8 px white dots ringed 2 px at both ends, across or down", () => {
    expect(atZoom1(decl(rule(".k-insert"), "height"))).toBe("2px");
    expect(decl(rule(".k-insert"), "background")).toBe("var(--k-color)");
    expect(atZoom1(decl(rule(".k-insert--v"), "width"))).toBe("2px");
    const dot = rule(".k-insert::before, .k-insert::after");
    expect(decl(dot, "content")).toBe('""');
    expect([atZoom1(decl(dot, "width")), atZoom1(decl(dot, "height"))]).toEqual(["8px", "8px"]);
    expect(decl(dot, "border-radius")).toBe("50%");
    expect(decl(dot, "background")).toBe("var(--white)");
    expect(decl(dot, "box-shadow")).toBe("0 0 0 calc(2 * var(--k-px)) var(--k-color)");
    expect(atZoom1(decl(rule(".k-insert:not(.k-insert--v)::before"), "left"))).toBe("-3px");
    expect(atZoom1(decl(rule(".k-insert:not(.k-insert--v)::after"), "right"))).toBe("-3px");
    expect(atZoom1(decl(rule(".k-insert--v::before"), "top"))).toBe("-3px");
    expect(atZoom1(decl(rule(".k-insert--v::after"), "bottom"))).toBe("-3px");
  });

  it("OV-10: a one-pixel --component edge, a purple chip, and a 65% --white scrim, so the frame outside reads at 35%", () => {
    const edge = rule(".k-boundary");
    expect(decl(edge, "border")).toBe("var(--k-px) solid var(--component)");
    expect(atZoom1(decl(edge, "border-radius"))).toBe("3px");
    const [, spread, scrim] = decl(edge, "box-shadow")!.match(/^0 0 0 calc\((\d+) \* var\(--k-px\)\) (.+)$/) ?? [];
    expect(Number(spread)).toBeGreaterThanOrEqual(10000);
    const alpha = Number(scrim?.match(/^color-mix\(in srgb, var\(--white\) (\d+)%, transparent\)$/)?.[1]);
    // Content under a white scrim at a on a white ground shows at 1 - a: E06's 35%.
    expect(1 - alpha / 100).toBeCloseTo(0.35, 5);
    expect(decl(rule(".k-boundary-clip"), "overflow")).toBe("hidden");
    expect(decl(rule(".k-selchip--component"), "--k-color")).toBe("var(--component)");
  });

  it("OV-11: the lock mark is grey: a --muted outline, an --ink-2 chip with an 11 px glyph", () => {
    expect(decl(rule(".k-hover--lock"), "--k-color")).toBe("var(--muted)");
    expect(decl(rule(".k-selchip--lock"), "--k-color")).toBe("var(--ink-2)");
    const glyph = rule(".k-selchip--lock > svg");
    expect([decl(glyph, "width"), decl(glyph, "height")]).toEqual(["11px", "11px"]);
    expect(decl(glyph, "stroke")).toBe("currentColor");
    // The crossfading label starts after the glyph: padding 6 + glyph 11 + gap 4.
    expect(decl(rule(".k-selchip--lock > .k-label-out"), "left")).toBe("21px");
    expect(decl(rule(".k-selchip--lock"), "gap")).toBe("4px");
  });

  it("OV-13: guides are one-pixel --measure lines, across or down", () => {
    expect(decl(rule(".k-guide"), "background")).toBe("var(--measure)");
    expect(decl(rule(".k-guide--h"), "height")).toBe("var(--k-px)");
    expect(decl(rule(".k-guide--v"), "width")).toBe("var(--k-px)");
  });

  it("modifiers set only --k-color, never a text colour, so one rule colours every chip's text in every theme", () => {
    for (const sel of [".k-selchip--component", ".k-selchip--lock", ".k-hover--lock"]) expect(decl(rule(sel), "color"), sel).toBeUndefined();
    // .e-dark's own chip rule (tokens-dark.css) gives the same token, so the two never disagree.
    expect(read("tokens-dark.css")).toMatch(/\.e-dark \.k-selchip:not\(\[data-person\]\) \{\s*color: var\(--on-sel\);\s*\}/);
  });

  it("chip and readout text reads at 4.5:1 in light, the dark block and .e-dark", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const c = (t: string) => colour(theme, t);
      const ratios: Record<string, number> = {
        chip: contrast(c("--on-sel"), c("--sel")),
        component: contrast(c("--on-sel"), c("--component")),
        lock: contrast(c("--on-sel"), c("--ink-2")),
        // color-mix(in srgb, --measure 85%, --ink) is --ink at 15% over the opaque pink.
        readout: contrast(c("--on-ink"), over(c("--ink"), c("--measure"), 0.15)),
      };
      for (const [what, ratio] of Object.entries(ratios)) expect(ratio, `${name} ${what}`).toBeGreaterThanOrEqual(4.5);
    }
    // Why the readout exists: E06's white on --measure is under 4.5:1.
    expect(contrast(colour(light, "--white"), colour(light, "--measure"))).toBeLessThan(4.5);
  });

  it("takes every colour from the inspa tokens: no literal colour", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(/);
    expect(css).not.toMatch(/(?<![-\w])(?:white|black)(?![-\w])/);
    for (const [sel, body] of top) {
      for (const [, prop, value] of body.matchAll(/(?:^|[;\s])((?:background|color|fill|stroke|border|box-shadow)[\w-]*)\s*:\s*([^;]+);/g)) {
        if (/^(transparent|none|hidden|\d|currentColor$)/.test(value!.trim()) || /width|radius|linecap|linejoin/.test(prop!)) continue;
        expect(value, `${sel} { ${prop} }`).toMatch(/var\(--|currentColor/);
      }
    }
  });

  it("every token it reads is an inspa token, and every one that turns dark turns dark under .e-dark too", () => {
    const sameInBoth = new Set(CANVAS_KIT_COLOURS.map((t) => `${t} has no dark value`));
    expect(tokenProblems(css, LOCAL).filter((p) => !sameInBoth.has(p))).toEqual([]);
    for (const t of CANVAS_KIT_COLOURS) expect(light, t).toMatch(new RegExp(`${t}:`));
  });

  it("motion: only the chip's label crossfades, over --dur-1, linear, opacity only, inside no-preference", () => {
    const inner = ruleOf(noPref);
    expect(decl(inner(".k-selchip:has(> .k-label-out) > .k-label"), "animation")).toBe("k-ov-in var(--dur-1) linear both");
    expect(decl(inner(".k-selchip > .k-label-out"), "animation")).toBe("k-ov-out var(--dur-1) linear both");
    expect(rules(noPref).size).toBe(2);
    const outside = css.replace(`@media (prefers-reduced-motion: no-preference) {${noPref}}`, "");
    expect(outside).not.toMatch(/(^|[;{\s])(animation|transition)(-[\w-]+)?\s*:/);
    expect(css).not.toMatch(/transition/);
    const names = [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]!);
    expect(names).toEqual(["k-ov-in", "k-ov-out"]);
    for (const name of names) {
      for (const [, prop] of block(css, `@keyframes ${name} {`).matchAll(/([\w-]+)\s*:/g)) expect(prop, name).toBe("opacity");
    }
    // Hover, handles, the caret, the dim and the sketch never move; nothing under reduced motion moves at all.
    expect(noPref).not.toMatch(/k-hover|k-sel\b|k-edge|k-caret|k-boundary|k-sketch|k-gap|k-insert|k-guide/);
    expect(css).not.toMatch(/prefers-reduced-motion: reduce/);
    // The 80 ms is the token's (POL-Motion "Selection chip").
    expect(light).toMatch(/--dur-1:\s*80ms;/);
  });
});
