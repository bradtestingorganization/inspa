// Frames (#313): @inspa/kit/frames.css draws a frame's header with its chips (v2, E04: FR-2, FR-3, FR-5, FR-6, FR-8 to
// FR-11), the frame's other states stacked behind it with the count of the rest (FR-4), and E00's state switcher and
// flow arrows, with the master doc's sizes (project/editor2.css on project/editor.css), on the inspa tokens only.
// Nothing in it moves (docs/polish.md: hover and press are instant). Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { colour, contrast, dark, decl, eDark, eNeutral, kit, light, over, read, ruleOf, tokenProblems, tokens } from "./css";

const css = read("frames.css");
const rule = ruleOf(css);
const THEMES = { light, dark, ".e-dark": eDark, ".e-neutral": eNeutral };

/** A chip's ground: paper at 78% over the canvas it sits on. */
const chipGround = (theme: string) => over(colour(theme, "--paper"), colour(theme, "--canvas"), 0.78);

describe("@inspa/kit frames (#313)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./frames.css"]).toBe("./frames.css");
    expect(pkg.files).toContain("frames.css");
  });

  it("frame header (FR-2, .v-fh and E00's .e-fh): 22 px, 12 px ink-2 on one line, 6 px apart", () => {
    const fh = rule(".v-fh, .e-fh");
    expect(decl(fh, "position")).toBe("absolute");
    expect(decl(fh, "display")).toBe("flex");
    expect(decl(fh, "align-items")).toBe("center");
    expect(decl(fh, "gap")).toBe("6px");
    // 22 px whether or not the frame has chips, so names in a row line up. .e-fh was min-height 22 px with content
    // never taller (the switcher is 22 px), so its box does not change.
    expect(decl(fh, "height")).toBe("22px");
    expect(decl(fh, "color")).toBe("var(--ink-2)");
    expect(decl(fh, "white-space")).toBe("nowrap");
    expect(decl(fh, "font")).toBe("var(--fw-regular) var(--fs-small) / var(--lh-small) var(--sans)");
    expect(tokens).toMatch(/--fs-small:\s*12px;/);
  });

  it("frame header: the name is semibold ink and truncates first; the route is 11 px mono muted and keeps its width", () => {
    const b = rule(".v-fh b, .e-fh b");
    expect(decl(b, "color")).toBe("var(--ink)");
    expect(decl(b, "font-weight")).toBe("var(--fw-semibold)");
    expect(decl(b, "min-width")).toBe("0");
    expect(decl(b, "overflow")).toBe("hidden");
    expect(decl(b, "text-overflow")).toBe("ellipsis");
    const m = rule(".v-fh .m, .e-fh .m");
    expect(decl(m, "flex")).toBe("none");
    expect(decl(m, "font-family")).toBe("var(--mono)");
    expect(decl(m, "font-size")).toBe("var(--fs-label)");
    expect(tokens).toMatch(/--fs-label:\s*11px;/);
    expect(decl(m, "color")).toBe("var(--muted)");
  });

  it("chip (FR-3, FR-5, FR-6, FR-11): drawn 22 px, 6 px radius, paper at 78% with a line-strong ring, 11 px", () => {
    const c = rule(".v-chip");
    expect(decl(c, "height")).toBe("22px");
    expect(decl(c, "box-sizing")).toBe("border-box");
    expect(decl(c, "border-radius")).toBe("6px");
    expect(decl(c, "padding")).toBe("0 7px");
    expect(decl(c, "gap")).toBe("4px");
    expect(decl(c, "flex")).toBe("none");
    expect(decl(c, "background")).toBe("color-mix(in srgb, var(--paper) 78%, transparent)");
    expect(decl(c, "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
    expect(decl(c, "color")).toBe("var(--ink-2)");
    expect(decl(c, "font")).toBe("var(--fw-medium) var(--fs-label) / 1 var(--sans)");
    // A real <button> loses the browser's chrome.
    expect(decl(c, "border")).toBe("0");
    expect(decl(c, "margin")).toBe("0");
    expect(decl(rule(".v-chip svg"), "width")).toBe("11px");
    expect(decl(rule(".v-chip svg"), "height")).toBe("11px");
    const n = rule(".v-chip .c");
    expect(decl(n, "font")).toBe("var(--fw-semibold) 10px / 1 var(--mono)");
    expect(decl(n, "color")).toBe("var(--muted)");
  });

  it("chip hit area is at least 24 px (SY-2): a transparent ::before 1 px past the drawn chip, at least 24 px wide", () => {
    const c = rule(".v-chip");
    expect(decl(c, "position")).toBe("relative");
    expect(decl(c, "min-width")).toBe("24px");
    const hit = rule(".v-chip::before");
    expect(decl(hit, "content")).toBe('""');
    expect(decl(hit, "position")).toBe("absolute");
    const inset = decl(hit, "inset")!
      .split(/\s+/)
      .map((v) => parseFloat(v));
    const [top, , bottom] = inset.length === 2 ? [inset[0]!, inset[1]!, inset[0]!] : [inset[0]!, inset[1]!, inset[2]!];
    const drawn = parseFloat(decl(c, "height")!);
    expect(drawn - top - bottom).toBeGreaterThanOrEqual(24);
    // Transparent: it draws nothing.
    expect(decl(hit, "background")).toBeUndefined();
    expect(decl(hit, "box-shadow")).toBeUndefined();
  });

  it("chip states: open or selected is a 1.5 px ink ring; hover and press fill; focus is the kit ring, raised; disabled dims", () => {
    const on = rule('.v-chip:is(.v-chip--on, [aria-expanded="true"], [data-popup-open])');
    expect(decl(on, "box-shadow")).toBe("inset 0 0 0 1.5px var(--ink)");
    const plain = ":is(button, a).v-chip:not(.v-chip--draft, .v-chip--pin, .v-chip--err)";
    expect(decl(rule(`${plain}:hover`), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(`${plain}:active`), "background")).toBe("var(--fill-on)");
    const focus = rule(".v-chip:focus-visible");
    expect(decl(focus, "outline")).toBe("none");
    expect(decl(focus, "z-index")).toBe("1");
    expect(decl(focus, "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong), var(--focus-ring)");
    expect(decl(rule('.v-chip:is(.v-chip--on, [aria-expanded="true"], [data-popup-open]):focus-visible'), "box-shadow")).toBe(
      "inset 0 0 0 1.5px var(--ink), var(--focus-ring)",
    );
    expect(decl(rule(".v-chip:is(.v-chip--pin, .v-chip--err):focus-visible"), "box-shadow")).toBe("var(--focus-ring)");
    expect(decl(rule('.v-chip:is(:disabled, [aria-disabled="true"])'), "opacity")).toBe("0.45");
  });

  it("status chips: draft hatched from --hatch and paper, pinned in note, crashed in danger, both on the chip's ground", () => {
    expect(decl(rule(".v-chip--draft"), "background")).toBe("repeating-linear-gradient(135deg, var(--hatch) 0 4px, var(--paper) 4px 8px)");
    const pin = rule(".v-chip--pin");
    expect(decl(pin, "background")).toBe("linear-gradient(var(--note-soft), var(--note-soft)), color-mix(in srgb, var(--paper) 78%, transparent)");
    expect(decl(pin, "box-shadow")).toBe("none");
    expect(decl(pin, "color")).toBe("var(--note-text)");
    expect(decl(pin, "font-weight")).toBe("var(--fw-semibold)");
    const err = rule(".v-chip--err");
    expect(decl(err, "background")).toBe("linear-gradient(var(--danger-soft), var(--danger-soft)), color-mix(in srgb, var(--paper) 78%, transparent)");
    expect(decl(err, "box-shadow")).toBe("none");
    expect(decl(err, "color")).toBe("var(--danger)");
    expect(decl(err, "font-weight")).toBe("var(--fw-semibold)");
  });

  it("draft hatch (#518): the doc's --fill in light; in the dark block and .e-dark --fill-on, which reads at 1.3:1 on paper", () => {
    expect(light).toMatch(/--hatch:\s*var\(--fill\);/);
    expect(dark).toMatch(/--hatch:\s*var\(--fill-on\);/);
    expect(eDark).toMatch(/--hatch:\s*var\(--fill-on\);/);
    for (const [name, theme] of Object.entries({ dark, ".e-dark": eDark })) {
      expect(contrast(colour(theme, "--hatch"), colour(theme, "--paper")), `${name} stripes`).toBeGreaterThanOrEqual(1.3);
      // What #313 (04:15) saw: --fill on dark paper, where the stripes all but vanish.
      expect(contrast(colour(theme, "--fill"), colour(theme, "--paper")), `${name} old stripes`).toBeLessThan(1.3);
    }
  });

  it("chip text reads at 4.5:1 in light, the dark block and .e-dark, on the ground each chip draws over the canvas", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const ground = chipGround(theme);
      const ratios = {
        label: contrast(colour(theme, "--ink-2"), ground),
        count: contrast(colour(theme, "--muted"), ground),
        draftOnHatch: contrast(colour(theme, "--ink-2"), colour(theme, "--hatch")),
        draftOnPaper: contrast(colour(theme, "--ink-2"), colour(theme, "--paper")),
        pinned: contrast(colour(theme, "--note-text"), over(colour(theme, "--note-soft"), ground)),
        crashed: contrast(colour(theme, "--danger"), over(colour(theme, "--danger-soft"), ground)),
        route: contrast(colour(theme, "--muted"), colour(theme, "--canvas")),
        stackn: contrast(colour(theme, "--on-ink"), colour(theme, "--ink")),
      };
      for (const [what, ratio] of Object.entries(ratios)) expect(ratio, `${name} ${what}`).toBeGreaterThanOrEqual(4.5);
    }
    // Why the pinned chip takes --note-text: --note itself on its soft fill over the canvas is under 4.5:1 in light.
    expect(contrast(colour(light, "--note"), over(colour(light, "--note-soft"), colour(light, "--canvas")))).toBeLessThan(4.5);
  });

  it("explore chip (FR-19, FR-20): ink semibold in a 1 px dashed ink-2 ring on the chip's ground, never the hatch or a hue", () => {
    const x = rule(".v-chip--explore");
    expect(decl(x, "outline")).toBe("1px dashed var(--ink-2)");
    expect(decl(x, "outline-offset")).toBe("-1px");
    // The dash replaces the solid line-strong ring.
    expect(decl(x, "box-shadow")).toBe("none");
    expect(decl(x, "color")).toBe("var(--ink)");
    expect(decl(x, "font-weight")).toBe("var(--fw-semibold)");
    // The chip's own paper ground: no hatch (the draft's) and no soft hue (pinned's note, crashed's danger).
    expect(decl(x, "background")).toBeUndefined();
    expect(decl(x, "background-image")).toBeUndefined();
    expect(x).not.toMatch(/gradient|--note|--danger|--sel|--fill\b/);
  });

  it("explore chip keeps the chip's size: drawn 22 px with a 24 px hit area, because the dash is an inset outline", () => {
    const x = rule(".v-chip--explore");
    // A border would shrink the padding box that ::before is placed in, and with it the 24 px target (SY-2).
    for (const prop of ["border", "border-width", "height", "padding", "min-width", "margin"]) expect(decl(x, prop), prop).toBeUndefined();
    expect(css).not.toMatch(/\.v-chip--explore[^{]*::before/);
    const hit = rule(".v-chip::before");
    const top = parseFloat(decl(hit, "inset")!.split(/\s+/)[0]!);
    expect(parseFloat(decl(rule(".v-chip"), "height")!) - 2 * top).toBeGreaterThanOrEqual(24);
  });

  it("explore chip states: hover and press fill like any chip (it may be a button); focus keeps the dash in the kit ring", () => {
    // Not one of the label-only status chips, so a <button> explore chip takes the plain chips' hover and press.
    const plain = ":is(button, a).v-chip:not(.v-chip--draft, .v-chip--pin, .v-chip--err)";
    expect(decl(rule(`${plain}:hover`), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(`${plain}:active`), "background")).toBe("var(--fill-on)");
    const focus = rule(".v-chip--explore:focus-visible");
    // .v-chip:focus-visible drops the outline; the explore chip puts its dash back and takes the ring alone.
    expect(decl(focus, "outline")).toBe("1px dashed var(--ink-2)");
    expect(decl(focus, "box-shadow")).toBe("var(--focus-ring)");
    // It comes after .v-chip:focus-visible (same specificity), so it wins.
    expect(css.indexOf(".v-chip--explore:focus-visible")).toBeGreaterThan(css.indexOf(".v-chip:focus-visible"));
  });

  it("explore chip reads in light, the dark block and .e-dark: text 4.5:1 and the dash 3:1 at rest, on hover and on press", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const grounds = { rest: chipGround(theme), hover: colour(theme, "--fill-hover"), press: colour(theme, "--fill-on") };
      for (const [state, ground] of Object.entries(grounds)) {
        expect(contrast(colour(theme, "--ink"), ground), `${name} ${state} text`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(colour(theme, "--ink-2"), ground), `${name} ${state} dash`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("state stack (FR-4, .v-behind and E00's .e-behind): app-white sheets on sh-1, --e-i x 6 px right and down", () => {
    const b = rule(".v-behind, .e-behind");
    expect(decl(b, "position")).toBe("absolute");
    expect(decl(b, "box-sizing")).toBe("border-box");
    expect(decl(b, "background")).toBe("var(--white)");
    expect(decl(b, "box-shadow")).toBe("var(--sh-1)");
    expect(decl(b, "border-radius")).toBe("4px");
    expect(decl(b, "translate")).toBe("calc(var(--e-i, 1) * 6px) calc(var(--e-i, 1) * 6px)");
    // --white is the one colour the dark themes leave alone: the user's app is never recoloured.
    expect(dark).not.toMatch(/--white:/);
    expect(eDark).not.toMatch(/--white:/);
    expect(eNeutral).not.toMatch(/--white:/);
  });

  it("state count (FR-4, .v-stackn): an 18 px ink pill, mono 10 px on-ink, a label that clicks fall through", () => {
    const n = rule(".v-stackn");
    expect(decl(n, "position")).toBe("absolute");
    expect(decl(n, "height")).toBe("18px");
    expect(decl(n, "padding")).toBe("0 6px");
    expect(decl(n, "border-radius")).toBe("9px");
    expect(decl(n, "background")).toBe("var(--ink)");
    expect(decl(n, "color")).toBe("var(--on-ink)");
    expect(decl(n, "font")).toBe("var(--fw-semibold) 10px / 1 var(--mono)");
    // Under the 24 px target, so it is not one: the sheet under it takes the click.
    expect(decl(n, "pointer-events")).toBe("none");
  });

  it("E00 state switcher (replaced by the state chip and menu): a 2 px padded capsule, 18 px states, the shown one in ink", () => {
    const st = rule(".e-states");
    expect(decl(st, "display")).toBe("inline-flex");
    expect(decl(st, "gap")).toBe("1px");
    expect(decl(st, "padding")).toBe("2px");
    expect(decl(st, "border-radius")).toBe("6px");
    expect(decl(st, "box-shadow")).toBe("inset 0 0 0 1px var(--line)");
    expect(decl(st, "background")).toBe("color-mix(in srgb, var(--paper) 70%, transparent)");
    const item = rule(".e-states > *");
    expect(decl(item, "height")).toBe("18px");
    expect(decl(item, "padding")).toBe("0 6px");
    expect(decl(item, "border-radius")).toBe("4px");
    expect(decl(item, "color")).toBe("var(--muted)");
    expect(decl(item, "font")).toBe("var(--fw-regular) 10.5px / 1 var(--sans)");
    expect(decl(item, "border")).toBe("0");
    expect(decl(item, "margin")).toBe("0");
    const on = rule(
      '.e-states > :is(.on, [aria-pressed="true"], [aria-checked="true"]), .e-states > :is(.on, [aria-pressed="true"], [aria-checked="true"]):is(:hover, :active)',
    );
    expect(decl(on, "background")).toBe("var(--ink)");
    expect(decl(on, "color")).toBe("var(--on-ink)");
  });

  it("E00 switcher states: hover and press fill, focus is the field ring raised over its neighbours, disabled dims", () => {
    expect(decl(rule(".e-states > :hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".e-states > :active"), "background")).toBe("var(--fill-on)");
    const focus = rule(".e-states > :focus-visible");
    expect(decl(focus, "outline")).toBe("none");
    expect(decl(focus, "box-shadow")).toBe("0 0 0 1px var(--paper), 0 0 0 3px var(--sel)");
    // #363 QA: the shown (ink) state 1 px away covered the ring's edge.
    expect(decl(focus, "position")).toBe("relative");
    expect(decl(focus, "z-index")).toBe("1");
    expect(decl(rule('.e-states > :is(:disabled, [aria-disabled="true"])'), "opacity")).toBe("0.45");
  });

  it("E00 switcher text reads in both themes: muted on the capsule over the canvas, on-ink on ink, at least 4.5:1", () => {
    for (const theme of Object.values(THEMES)) {
      const capsule = over(colour(theme, "--paper"), colour(theme, "--canvas"), 0.7);
      expect(contrast(colour(theme, "--muted"), capsule)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour(theme, "--on-ink"), colour(theme, "--ink"))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour(theme, "--muted"), colour(theme, "--canvas"))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("fidelity dial (FR-18, .v-dial): a 22 px fill track, 2 px padded, of 18 px items; the level showing on paper and sh-1", () => {
    const d = rule(".v-dial");
    expect(decl(d, "display")).toBe("inline-flex");
    expect(decl(d, "box-sizing")).toBe("border-box");
    expect(decl(d, "height")).toBe("22px");
    expect(decl(d, "padding")).toBe("2px");
    expect(decl(d, "gap")).toBe("2px");
    expect(decl(d, "border-radius")).toBe("6px");
    expect(decl(d, "background")).toBe("var(--fill)");
    const item = rule(".v-dial > *");
    expect(decl(item, "height")).toBe("18px");
    expect(decl(item, "padding")).toBe("0 7px");
    expect(decl(item, "border-radius")).toBe("4px");
    expect(decl(item, "color")).toBe("var(--muted)");
    expect(decl(item, "font")).toBe("var(--fw-medium) var(--fs-label) / 1 var(--sans)");
    expect(decl(item, "border")).toBe("0");
    expect(decl(item, "background")).toBe("transparent");
    const on = rule('.v-dial > :is(.on, [aria-pressed="true"], [aria-checked="true"])');
    expect(decl(on, "background")).toBe("var(--paper)");
    expect(decl(on, "color")).toBe("var(--ink)");
    expect(decl(on, "box-shadow")).toBe("var(--sh-1)");
    // Same weight as the others: a bolder label is wider and the header would shift on every ⇧F.
    expect(decl(on, "font-weight")).toBeUndefined();
    expect(decl(rule(".v-dial > :hover"), "color")).toBe("var(--ink)");
  });

  it("fidelity dial: 24 px hit areas that never overlap (SY-2), the kit focus ring raised, disabled dims", () => {
    // 18 px drawn + 3 px above and below = 24 px; nothing sideways, so the 2 px gap keeps neighbours apart.
    expect(decl(rule(".v-dial > *"), "position")).toBe("relative");
    const hit = rule(".v-dial > *::before");
    expect(decl(hit, "content")).toBe('""');
    expect(decl(hit, "position")).toBe("absolute");
    expect(decl(hit, "inset")).toBe("-3px 0");
    const focus = rule(".v-dial > :focus-visible");
    expect(decl(focus, "z-index")).toBe("1");
    expect(decl(focus, "outline")).toBe("none");
    expect(decl(focus, "box-shadow")).toBe("var(--focus-ring)");
    expect(decl(rule('.v-dial > :is(.on, [aria-pressed="true"], [aria-checked="true"]):focus-visible'), "box-shadow")).toBe("var(--sh-1), var(--focus-ring)");
    const off = rule('.v-dial > :is(:disabled, [aria-disabled="true"])');
    expect(decl(off, "opacity")).toBe("0.45");
    expect(decl(off, "pointer-events")).toBe("none");
  });

  it("fidelity dial text reads at 4.5:1 in light, the dark block and .e-dark: muted on the track, ink on paper", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      expect(contrast(colour(theme, "--muted"), colour(theme, "--fill")), `${name} rest`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour(theme, "--ink"), colour(theme, "--fill")), `${name} hover`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour(theme, "--ink"), colour(theme, "--paper")), `${name} on`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("flow arrow: a 1.5 px muted line with a 6 x 8 px head, kept that size on screen at any zoom; --down turns it", () => {
    const f = rule(".e-flow");
    expect(decl(f, "--e-px")).toBe("calc(1px / var(--k-zoom, 1))");
    expect(decl(f, "height")).toBe("0");
    expect(decl(f, "border-top")).toBe("calc(1.5 * var(--e-px)) solid var(--muted)");
    expect(decl(f, "pointer-events")).toBe("none");
    const head = rule(".e-flow::after");
    expect(decl(head, "content")).toBe('""');
    expect(decl(head, "border")).toBe("calc(4 * var(--e-px)) solid transparent");
    expect(decl(head, "border-left")).toBe("calc(6 * var(--e-px)) solid var(--muted)");
    expect(decl(head, "border-right")).toBe("0");
    expect(decl(rule(".e-flow--down"), "transform")).toBe("rotate(90deg)");
    expect(decl(rule(".e-flow--down"), "transform-origin")).toBe("0 0");
  });

  it("uses only the inspa tokens: no literal colour anywhere", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(\s*\d/);
    expect(css).not.toMatch(/(?<![-\w])(?:white|black)(?![-\w])/);
  });

  it("every token it reads is an inspa token, and every one that turns dark turns dark under .e-dark too", () => {
    expect(tokenProblems(css, ["--e-i", "--e-px", "--k-zoom"])).toEqual([]);
  });

  it("nothing moves: no transition or animation (hover and press are instant; the frame's crossfade is the canvas kit's)", () => {
    expect(css).not.toMatch(/\b(?:transition|animation)\s*:/);
    expect(css).not.toMatch(/@keyframes/);
  });
});
