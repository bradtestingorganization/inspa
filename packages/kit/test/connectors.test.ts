// Connectors and flows (#313, E05): @inspa/kit/connectors.css draws the connector (FR-12: straight segments, the
// routed path, kinds, strength, heads, the source dot and the hover lead), its label (FR-13) and popover body, a
// flow's step numbers and dim (FR-14) and the canvas note (FR-16), with the master doc's sizes (project/editor2.css),
// on the inspa tokens only, in the two editor themes (neutral light and dark; Decisions › Themes). Parses the
// stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { block, colour, contrast, dark, decl, eDark, kit, light, read, ruleOf, tokenProblems } from "./css";

const raw = readFileSync(join(kit, "connectors.css"), "utf8");
const css = read("connectors.css");
const rule = ruleOf(css);
const THEMES = { light, dark, ".e-dark": eDark };
type RGBA = ReturnType<typeof colour>;
/** Decisions › Themes: neutral light is the editor's default ground (E03 SH-1 draws #e6e6e4). */
const NEUTRAL_CANVAS: RGBA = [0xe6, 0xe6, 0xe4, 1];
const grounds = (theme: string): [string, RGBA][] =>
  theme === light
    ? [
        ["warm", colour(light, "--canvas")],
        ["neutral", NEUTRAL_CANVAS],
      ]
    : [["canvas", colour(theme, "--canvas")]];

describe("@inspa/kit connectors and flows (#313, E05)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./connectors.css"]).toBe("./connectors.css");
    expect(pkg.files).toContain("connectors.css");
  });

  it("reads only inspa tokens, each with its dark value, and no raw colours", () => {
    expect(tokenProblems(css, ["--v-px", "--v-c", "--v-strength", "--v-seen", "--k-zoom"])).toEqual([]);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });

  it("strokes stay their screen size at every zoom (--k-zoom), and connectors never take the pointer", () => {
    const base = rule(":where(.v-ch, .v-cv, .v-head, .v-cdot, .v-croute, .v-cl, .v-stepn, .v-note)");
    expect(decl(base, "--v-px")).toBe("calc(1px / var(--k-zoom, 1))");
    expect(decl(base, "position")).toBe("absolute");
    const line = rule(":where(.v-ch, .v-cv, .v-head, .v-cdot, .v-croute)");
    expect(decl(line, "--v-c")).toBe("var(--muted)");
    expect(decl(line, "pointer-events")).toBe("none");
    expect(decl(line, "opacity")).toBe("calc(var(--v-strength) * var(--v-seen))");
    expect(decl(rule(".v-ch"), "border-top")).toBe("calc(1.5 * var(--v-px)) solid var(--v-c)");
    expect(decl(rule(".v-cv"), "border-left")).toBe("calc(1.5 * var(--v-px)) solid var(--v-c)");
    const path = rule(".v-croute path");
    expect(decl(path, "stroke-width")).toBe("1.5px");
    expect(decl(path, "vector-effect")).toBe("non-scaling-stroke");
    expect(decl(path, "stroke-linejoin")).toBe("round");
    // Only the invisible 12 px hit stroke takes the click (E05 › Select).
    const hit = rule(".v-croute path.hit");
    expect(decl(hit, "stroke")).toBe("transparent");
    expect(decl(hit, "stroke-width")).toBe("12px");
    expect(decl(hit, "pointer-events")).toBe("stroke");
  });

  it("kinds (E05): Link solid, Redirect dashed, Opens dotted 2 px, Seen at half strength", () => {
    expect(decl(rule(".v-ch--dash"), "border-top-style")).toBe("dashed");
    expect(decl(rule(".v-cv--dash"), "border-left-style")).toBe("dashed");
    expect(decl(rule(".v-ch--dot"), "border-top-style")).toBe("dotted");
    expect(decl(rule(".v-ch--dot"), "border-top-width")).toBe("calc(2 * var(--v-px))");
    expect(decl(rule(".v-cv--dot"), "border-left-style")).toBe("dotted");
    expect(decl(rule(".v-croute--dash path"), "stroke-dasharray")).toBe("5 4");
    expect(decl(rule(".v-croute--dot path"), "stroke-width")).toBe("2px");
    const seen = [...css.matchAll(/([^{}]+)\{\s*--v-seen:\s*0\.5;/g)].map((m) => m[1]!);
    expect(seen.join()).toMatch(/\.v-ch--seen.*\.v-cv--seen.*\.v-head--seen.*\.v-croute--seen/);
  });

  it("strength (E05): 35% faint, ⇧C brings every one to full, the selection is --sel at full and wins", () => {
    const order = ["--v-strength: 0.35", ".v-conns--all", "--v-c: var(--sel)"].map((s) => css.indexOf(s));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const sel = [...css.matchAll(/([^{}]+)\{\s*--v-c:\s*var\(--sel\);\s*--v-strength:\s*1;\s*--v-seen:\s*1;/g)];
    expect(sel[0]?.[1]).toMatch(/\.v-ch--sel.*\.v-cv--sel.*\.v-head--sel.*\.v-cdot--sel.*\.v-croute--sel/);
    expect(decl(rule(".v-conns--all :is(.v-ch, .v-cv, .v-head, .v-cdot, .v-croute)"), "--v-strength")).toBe("1");
    expect(decl(rule(".v-ch--lead"), "--v-c")).toBe("var(--sel)");
    expect(decl(rule(".v-ch--lead"), "border-top-style")).toBe("dashed");
  });

  it("heads are 7 px long and 9 px wide, right, down and up, all in the connector's colour", () => {
    const r = rule(".v-head");
    expect(decl(r, "border-left")).toBe("calc(7 * var(--v-px)) solid var(--v-c)");
    expect(decl(r, "border-top")).toBe("calc(4.5 * var(--v-px)) solid transparent");
    expect(decl(rule(".v-head--down"), "border-top")).toBe("calc(7 * var(--v-px)) solid var(--v-c)");
    expect(decl(rule(".v-head--up"), "border-bottom")).toBe("calc(7 * var(--v-px)) solid var(--v-c)");
    // editor2.css's .v-head--sel only recolours border-left, so a selected down head stayed grey: here the colour is
    // --v-c everywhere, so --sel recolours every direction.
    expect(raw).not.toMatch(/\.v-head--sel\s*\{[^}]*border-left-color/);
  });

  it("source dot: 8 px on --white with a 1.5 px ring", () => {
    const r = rule(".v-cdot");
    expect(decl(r, "width")).toBe("calc(8 * var(--v-px))");
    expect(decl(r, "border-radius")).toBe("50%");
    expect(decl(r, "background")).toBe("var(--white)");
    expect(decl(r, "box-shadow")).toBe("0 0 0 calc(1.5 * var(--v-px)) var(--v-c)");
  });

  it("lines read on the canvas in both editor themes (non-text 3:1 at full; selected --sel too)", () => {
    for (const [name, theme] of Object.entries(THEMES))
      for (const [g, ground] of grounds(theme)) {
        expect(contrast(colour(theme, "--muted"), ground), `muted on ${g} ${name}`).toBeGreaterThanOrEqual(3);
        expect(contrast(colour(theme, "--sel"), ground), `sel on ${g} ${name}`).toBeGreaterThanOrEqual(3);
      }
  });

  it("label (FR-13): a 20 px pill, paper with sh-1 and a line ring, 10.5 px ink-2; selected in --sel-text", () => {
    const r = rule(".v-cl");
    expect(decl(r, "height")).toBe("20px");
    expect(decl(r, "padding")).toBe("0 7px");
    expect(decl(r, "border-radius")).toBe("5px");
    expect(decl(r, "background")).toBe("var(--paper)");
    expect(decl(r, "box-shadow")).toBe("var(--sh-1), inset 0 0 0 1px var(--line)");
    expect(decl(r, "font")).toBe("var(--fw-regular) 10.5px / 1 var(--sans)");
    expect(decl(r, "scale")).toBe("calc(1 / var(--k-zoom, 1))");
    expect(decl(rule(".v-cl--sel"), "color")).toBe("var(--sel-text)");
    for (const [name, theme] of Object.entries(THEMES)) {
      expect(contrast(colour(theme, "--ink-2"), colour(theme, "--paper")), `label ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour(theme, "--sel-text"), colour(theme, "--paper")), `selected label ${name}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("popover body: a 70 px key column in muted, mono code, actions 6 px apart", () => {
    const kv = rule(".v-kv");
    expect(decl(kv, "display")).toBe("grid");
    expect(decl(kv, "grid-template-columns")).toBe("70px minmax(0, 1fr)");
    expect(decl(rule(".v-kv > .k"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-kv .code"), "font-family")).toBe("var(--mono)");
    expect(decl(rule(".v-acts"), "gap")).toBe("6px");
    for (const [name, theme] of Object.entries(THEMES))
      for (const ground of ["--paper", "--float"]) {
        // A .v-pop sits on --float (surfaces.css): keys and values read there too.
        expect(contrast(colour(theme, "--muted"), colour(theme, ground)), `key on ${ground} ${name}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(colour(theme, "--ink-2"), colour(theme, ground)), `value on ${ground} ${name}`).toBeGreaterThanOrEqual(4.5);
      }
  });

  it("flows (FR-14): ink step numbers, 20 px, tabular; frames out of the flow at 30%, easing only with motion on", () => {
    const n = rule(".v-stepn");
    expect(decl(n, "min-width")).toBe("20px");
    expect(decl(n, "padding")).toBe("0 5px");
    expect(decl(n, "border-radius")).toBe("var(--r-pill)");
    expect(decl(n, "background")).toBe("var(--ink)");
    expect(decl(n, "color")).toBe("var(--on-ink)");
    expect(decl(n, "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(rule(".v-flow-out, .v-flow-dim, [data-flow-dim]"), "opacity")).toBe("0.3");
    expect(decl(rule(".v-flow-in"), "opacity")).toBe("1");
    const motion = block(css, "@media (prefers-reduced-motion: no-preference) {");
    expect(motion).toMatch(/transition:\s*opacity var\(--dur-3\) var\(--ease-out\)/);
    // Only the flow dim moves, and only opacity (docs/polish.md).
    expect(css.replace(motion, "")).not.toMatch(/transition|animation/);
    for (const [name, theme] of Object.entries(THEMES))
      expect(contrast(colour(theme, "--on-ink"), colour(theme, "--ink")), `step ${name}`).toBeGreaterThanOrEqual(4.5);
  });

  it("canvas note (FR-16): 240 px sticky, 12 / 17 px, the same paper in both themes with 10:1 ink", () => {
    const r = rule(".v-note");
    expect(decl(r, "width")).toBe("240px");
    expect(decl(r, "padding")).toBe("10px 12px");
    expect(decl(r, "border-radius")).toBe("3px");
    expect(decl(r, "background")).toBe("var(--sticky)");
    expect(decl(r, "color")).toBe("var(--sticky-ink)");
    expect(decl(r, "font")).toBe("var(--fw-regular) var(--fs-small) / var(--lh-small) var(--sans)");
    expect(decl(rule(".v-note--sel"), "box-shadow")).toBe("var(--sh-1), 0 0 0 calc(1.5 * var(--v-px)) var(--sel)");
    expect(decl(rule(".v-note:focus-visible"), "box-shadow")).toBe("var(--sh-1), var(--focus-ring)");
    expect(light).toMatch(/--sticky:\s*#fff4d6;/);
    expect(dark).not.toMatch(/--sticky/);
    expect(eDark).not.toMatch(/--sticky/);
    expect(contrast(colour(light, "--sticky-ink"), colour(light, "--sticky"))).toBeGreaterThanOrEqual(10);
  });
});
