// Frames (#313): @inspa/kit/frames.css draws a frame's header with its chips (v2, E04: FR-2, FR-3, FR-5, FR-6, FR-8 to
// FR-11), the frame's other states stacked behind it with the count of the rest (FR-4), and E00's state switcher and
// flow arrows, with the master doc's sizes (project/editor2.css on project/editor.css), on the inspa tokens only.
// Nothing in it moves (docs/polish.md: hover and press are instant). Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { colour, contrast, dark, decl, eDark, eNeutral, kit, light, over, read, ruleOf, tokenProblems } from "./css";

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

  it("chip (FR-3, FR-5, FR-6, FR-11): drawn 22 px, 6 px radius, paper at 78% with a line-strong ring, 11 px", () => {
    const c = rule(".v-chip");
    expect(decl(c, "height")).toBe("22px");
    expect(decl(c, "box-sizing")).toBe("border-box");
    expect(decl(c, "border-radius")).toBe("var(--r-2)");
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
    expect(decl(n, "font")).toBe("var(--fw-semibold) var(--fs-mark) / 1 var(--mono)");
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

  it("explore chip reads in light, the dark block and .e-dark: text 4.5:1 and the dash 3:1 at rest, on hover and on press", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const grounds = { rest: chipGround(theme), hover: colour(theme, "--fill-hover"), press: colour(theme, "--fill-on") };
      for (const [state, ground] of Object.entries(grounds)) {
        expect(contrast(colour(theme, "--ink"), ground), `${name} ${state} text`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(colour(theme, "--ink-2"), ground), `${name} ${state} dash`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("E00 switcher text reads in both themes: muted on the capsule over the canvas, on-ink on ink, at least 4.5:1", () => {
    for (const theme of Object.values(THEMES)) {
      const capsule = over(colour(theme, "--paper"), colour(theme, "--canvas"), 0.7);
      expect(contrast(colour(theme, "--muted"), capsule)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour(theme, "--on-ink"), colour(theme, "--ink"))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour(theme, "--muted"), colour(theme, "--canvas"))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("fidelity dial text reads at 4.5:1 in light, the dark block and .e-dark: muted on the track, ink on paper", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      expect(contrast(colour(theme, "--muted"), colour(theme, "--fill")), `${name} rest`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour(theme, "--ink"), colour(theme, "--fill")), `${name} hover`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour(theme, "--ink"), colour(theme, "--paper")), `${name} on`).toBeGreaterThanOrEqual(4.5);
    }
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
