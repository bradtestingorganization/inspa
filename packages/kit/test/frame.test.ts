// The frame (#518, #313 slice 2): @inspa/kit/frame.css draws the app frame (FR-1) with the frame shadow tokens, frame
// status inside it (FR-8), the viewport edge (E04 anatomy 8) and the Spread bracket (FR-7), with the master doc's
// sizes (project/editor2.css .v-frame and the E04 Frames board), on the inspa tokens only. Parses the stylesheet:
// vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { block, colour, contrast, dark, decl, eDark, kit, light, read, rules, ruleOf, strip, tokenProblems } from "./css";

const css = read("frame.css");
const rule = ruleOf(css);
const THEMES = { light, dark, ".e-dark": eDark };
const NO_PREF = "@media (prefers-reduced-motion: no-preference) {";
const value = (theme: string, name: string) => theme.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1]?.trim();
/** A size written in screen px (`calc(N * var(--v-px))`, or `var(--v-px)` for 1), as N. */
const px = (v: string | undefined) => {
  if (v === "var(--v-px)") return 1;
  const n = v?.match(/^calc\((-?[\d.]+) \* var\(--v-px\)\)$/)?.[1];
  if (n === undefined) throw new Error(`not a screen size: ${v}`);
  return Number(n);
};

describe("@inspa/kit frame (#518)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./frame.css"]).toBe("./frame.css");
    expect(pkg.files).toContain("frame.css");
  });

  it("frame (FR-1, .v-frame): 4 px radius, --white in every theme, the frame shadow, content clipped", () => {
    const f = rule(".v-frame");
    expect(decl(f, "position")).toBe("absolute");
    expect(decl(f, "box-sizing")).toBe("border-box");
    expect(decl(f, "border-radius")).toBe("4px");
    expect(decl(rule(":where(.v-frame)"), "background")).toBe("var(--white)");
    expect(decl(f, "box-shadow")).toBe("var(--sh-frame)");
    expect(decl(f, "overflow")).toBe("hidden");
    // The user's app is never recoloured: --white is the one colour the dark themes leave alone.
    expect(dark).not.toMatch(/--white:/);
    expect(eDark).not.toMatch(/--white:/);
  });

  it("the frame's --white never beats canvas.css's loading grounds, in either load order (FR-8, no white flash)", () => {
    // canvas.css paints the loading frame from --k-last on single-class rules (specificity 0,1,0).
    const canvas = ruleOf(read("canvas.css"));
    expect(decl(canvas(".k-frame-ready"), "background")).toBe("var(--k-last, var(--white))");
    expect(decl(canvas(".k-frame-loading"), "background")).toBe("transparent");
    expect(decl(canvas(".k-frame-loading::after"), "background")).toBe("var(--k-last, var(--white))");
    // So the frame's own ground has to have no specificity at all: the .v-frame rule sets none, and every rule here that
    // grounds the frame is wholly a :where(), which loses to those classes whether frame.css loads before or after.
    expect(decl(rule(".v-frame"), "background")).toBeUndefined();
    expect(decl(rule(".v-frame"), "background-color")).toBeUndefined();
    const grounds = [...rules(css)].filter(([sel, body]) => sel.includes(".v-frame") && /(?:^|[;{\s])background(?:-color)?\s*:/.test(body));
    expect(grounds.map(([sel]) => sel)).toEqual([":where(.v-frame)"]);
    for (const [sel] of grounds) expect(sel).toMatch(/^:where\([^()]*\)$/);
  });

  it("selected is a 1.5 px --sel ring and hover a 1 px --line-strong ring, each with the drop under it; no handles", () => {
    expect(decl(rule(".v-frame--sel"), "box-shadow")).toBe("0 0 0 calc(1.5 * var(--v-px)) var(--sel), var(--sh-frame-drop)");
    expect(decl(rule(".v-frame--hover"), "box-shadow")).toBe("0 0 0 var(--v-px) var(--line-strong), var(--sh-frame-drop)");
    // A selected frame under the pointer keeps its blue ring: same specificity, so the later rule wins.
    expect(css.indexOf(".v-frame--sel {")).toBeGreaterThan(css.indexOf(".v-frame--hover {"));
    // Rings stay their size on screen under the camera's transform.
    expect(decl(rule(":where(.v-frame, .v-edge, .v-spread, .v-fstat)"), "--v-px")).toBe("calc(1px / var(--k-zoom, 1))");
    // No handles: nothing in the frame's rules draws children or corners.
    expect(css).not.toMatch(/\.v-frame[^{]*(?:::before|::after|> i)/);
  });

  it("--sh-frame is the doc's frame shadow from --ink in light; --sh-frame-drop is its drop layer alone", () => {
    const sh = value(light, "--sh-frame");
    const drop = value(light, "--sh-frame-drop");
    expect(sh).toBe("0 1px 2px color-mix(in srgb, var(--ink) 10%, transparent), 0 6px 20px color-mix(in srgb, var(--ink) 8%, transparent)");
    expect(drop).toBe("0 6px 20px color-mix(in srgb, var(--ink) 8%, transparent)");
    expect(sh!.endsWith(`, ${drop}`)).toBe(true);
    // editor2.css writes rgba(28,27,24,…): that is light --ink.
    expect(colour(light, "--ink").slice(0, 3)).toEqual([28, 27, 24]);
  });

  it("the frame shadow is defined in the dark block and in .e-dark: a 1 px line, like dark --sh-1, for both", () => {
    for (const [name, theme] of Object.entries({ dark, ".e-dark": eDark })) {
      expect(value(theme, "--sh-frame"), name).toBe(value(theme, "--sh-1"));
      expect(value(theme, "--sh-frame-drop"), name).toBe(value(theme, "--sh-1"));
    }
    // And the pinned themes (theme-force.css, made from tokens.css) carry them too.
    const force = strip(readFileSync(join(kit, "..", "ui", "src", "theme-force.css"), "utf8"));
    expect(force.match(/--sh-frame:/g)?.length).toBe(2);
    expect(force.match(/--sh-frame-drop:/g)?.length).toBe(2);
  });

  it("frame status (FR-8): Snapshot shows the last picture at 60%, Build broken dims the frame to 40% and wins", () => {
    expect(decl(rule(".v-frame--snap"), "opacity")).toBe("0.6");
    expect(decl(rule(".v-frame--dim"), "opacity")).toBe("0.4");
    expect(css.indexOf(".v-frame--dim {")).toBeGreaterThan(css.indexOf(".v-frame--snap {"));
  });

  it("status card (.v-fstat): centred in the frame, 12 px padded on paper with sh-2, 11.5 / 16 px ink-2; title, mono line, actions", () => {
    const c = rule(".v-fstat");
    expect(decl(c, "position")).toBe("absolute");
    expect(decl(c, "left")).toBe("50%");
    expect(decl(c, "top")).toBe("50%");
    expect(decl(c, "translate")).toBe("-50% -50%");
    expect(decl(c, "display")).toBe("flex");
    expect(decl(c, "flex-direction")).toBe("column");
    expect(px(decl(c, "gap"))).toBe(6);
    expect(px(decl(c, "padding"))).toBe(12);
    expect(px(decl(c, "border-radius"))).toBe(8);
    // 14 px in from each side of a small frame (the doc's 200 px frames), at most 280 px wide in a big one.
    expect(decl(c, "width")).toBe("min(calc(280 * var(--v-px)), calc(100% - 28 * var(--v-px)))");
    expect(decl(c, "background")).toBe("var(--paper)");
    expect(decl(c, "box-shadow")).toBe("var(--sh-2)");
    expect(decl(c, "color")).toBe("var(--ink-2)");
    expect(decl(c, "font")).toBe("var(--fw-regular) calc(11.5 * var(--v-px)) / calc(16 * var(--v-px)) var(--sans)");
    const t = rule(".v-fstat > b");
    expect(decl(t, "color")).toBe("var(--ink)");
    expect(px(decl(t, "font-size"))).toBe(12);
    expect(decl(t, "font-weight")).toBe("var(--fw-semibold)");
    const m = rule(".v-fstat > .m");
    expect(decl(m, "color")).toBe("var(--muted)");
    expect(decl(m, "font")).toBe("var(--fw-regular) calc(10.5 * var(--v-px)) / calc(15 * var(--v-px)) var(--mono)");
    expect(decl(rule(".v-fstat > .a"), "display")).toBe("flex");
    expect(px(decl(rule(".v-fstat > .a"), "gap"))).toBe(4);
  });

  it("status card actions: 24 px buttons on fill, the primary in ink; hover and press fill; the kit focus ring; disabled dims", () => {
    const b = rule(".v-fstat > .a > button");
    expect(px(decl(b, "height"))).toBeGreaterThanOrEqual(24);
    expect(decl(b, "padding")).toBe("0 calc(8 * var(--v-px))");
    expect(decl(b, "border")).toBe("0");
    expect(decl(b, "margin")).toBe("0");
    expect(decl(b, "background")).toBe("var(--fill)");
    expect(decl(b, "color")).toBe("var(--ink)");
    expect(decl(b, "font")).toBe("var(--fw-medium) calc(12 * var(--v-px)) / 1 var(--sans)");
    expect(decl(rule(".v-fstat > .a > button:hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".v-fstat > .a > button:active"), "background")).toBe("var(--fill-on)");
    const p = rule(".v-fstat > .a > button.p");
    expect(decl(p, "background")).toBe("var(--ink)");
    expect(decl(p, "color")).toBe("var(--on-ink)");
    expect(decl(rule(".v-fstat > .a > button.p:is(:hover, :active)"), "background")).toBe("var(--ink-2)");
    expect(decl(rule(".v-fstat > .a > button:focus-visible"), "box-shadow")).toBe("var(--focus-ring)");
    expect(decl(rule('.v-fstat > .a > button:is(:disabled, [aria-disabled="true"])'), "opacity")).toBe("0.45");
  });

  it("Crashed (.v-fstat--err): the title in danger inside a 1.5 px danger ring, over the card's sh-2", () => {
    expect(decl(rule(".v-fstat--err"), "box-shadow")).toBe("var(--sh-2), inset 0 0 0 calc(1.5 * var(--v-px)) var(--danger)");
    expect(decl(rule(".v-fstat--err > b"), "color")).toBe("var(--danger)");
  });

  it("status text reads at 4.5:1 on paper in light, OS dark and .e-dark, and on each button's ground", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const paper = colour(theme, "--paper");
      const ratios = {
        title: contrast(colour(theme, "--ink"), paper),
        line: contrast(colour(theme, "--ink-2"), paper),
        mono: contrast(colour(theme, "--muted"), paper),
        crashed: contrast(colour(theme, "--danger"), paper),
        button: contrast(colour(theme, "--ink"), colour(theme, "--fill")),
        buttonHover: contrast(colour(theme, "--ink"), colour(theme, "--fill-hover")),
        buttonPress: contrast(colour(theme, "--ink"), colour(theme, "--fill-on")),
        primary: contrast(colour(theme, "--on-ink"), colour(theme, "--ink")),
        primaryHover: contrast(colour(theme, "--on-ink"), colour(theme, "--ink-2")),
      };
      for (const [what, ratio] of Object.entries(ratios)) expect(ratio, `${name} ${what}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("viewport edge (.v-edge): a 24 px strip over the right edge, 8 px in, the frame's height, ew-resize", () => {
    const e = rule(".v-edge");
    expect(decl(e, "position")).toBe("absolute");
    expect(decl(e, "left")).toBe("100%");
    expect(decl(e, "top")).toBe("0");
    expect(decl(e, "bottom")).toBe("0");
    expect(px(decl(e, "width"))).toBeGreaterThanOrEqual(24);
    expect(px(decl(e, "margin-left"))).toBe(-8);
    expect(decl(e, "cursor")).toBe("ew-resize");
    expect(decl(e, "touch-action")).toBe("none");
  });

  it("viewport edge grip: a 6 x 60 px --sel pill just outside the frame, shown on hover, focus and while dragging, at once", () => {
    const g = rule(".v-edge::before");
    expect(decl(g, "content")).toBe('""');
    // At the strip's 8 px, which is the frame's edge: the grip sits just outside it, as E04 draws it.
    expect(px(decl(g, "left"))).toBe(8);
    expect(px(decl(g, "width"))).toBe(6);
    expect(decl(g, "height")).toBe("min(calc(60 * var(--v-px)), 50%)");
    expect(px(decl(g, "border-radius"))).toBe(3);
    expect(decl(g, "background")).toBe("var(--sel)");
    expect(decl(g, "opacity")).toBe("0");
    expect(decl(rule(".v-edge:is(:hover, :focus-visible, .v-edge--drag)::before"), "opacity")).toBe("1");
    expect(decl(rule(".v-edge:focus-visible::before"), "box-shadow")).toBe("var(--focus-ring)");
    // The grip reads against the canvas around the frame (3:1, non-text) in every theme.
    for (const [name, theme] of Object.entries(THEMES)) expect(contrast(colour(theme, "--sel"), colour(theme, "--canvas")), name).toBeGreaterThanOrEqual(3);
  });

  it("bottom viewport edge (.v-edge--b): a 24 px strip over the bottom edge, 8 px in, the frame's width, ns-resize", () => {
    const b = rule(".v-edge--b");
    // Every placement .v-edge sets is reset, so the strip lies along the bottom, not in a corner.
    expect(decl(b, "top")).toBe("100%");
    expect(decl(b, "right")).toBe("0");
    expect(decl(b, "bottom")).toBe("auto");
    expect(decl(b, "left")).toBe("0");
    expect(decl(b, "width")).toBe("auto");
    expect(px(decl(b, "height"))).toBeGreaterThanOrEqual(24);
    expect(decl(b, "margin-left")).toBe("0");
    expect(px(decl(b, "margin-top"))).toBe(-8);
    expect(decl(b, "cursor")).toBe("ns-resize");
    // It keeps .v-edge's position, layer, focus outline and touch handling: written as "v-edge v-edge--b".
    expect(decl(b, "position")).toBeUndefined();
    expect(decl(b, "touch-action")).toBeUndefined();
    // Equal specificity to the rules it overrides, so it must come after them.
    expect(css.indexOf(".v-edge--b {")).toBeGreaterThan(css.indexOf(".v-edge {"));
    expect(css.indexOf(".v-edge--b::before {")).toBeGreaterThan(css.indexOf(".v-edge::before {"));
  });

  it("bottom edge grip and readout: a 60 x 6 px --sel pill just below the frame, the readout 8 px under it, centred", () => {
    const g = rule(".v-edge--b::before");
    expect(decl(g, "left")).toBe("50%");
    expect(px(decl(g, "top"))).toBe(8);
    expect(decl(g, "translate")).toBe("-50% 0");
    expect(decl(g, "width")).toBe("min(calc(60 * var(--v-px)), 50%)");
    expect(px(decl(g, "height"))).toBe(6);
    // The pill's look and its show rules are .v-edge's, shared: hover, keyboard focus and dragging, at once.
    for (const prop of ["content", "position", "border-radius", "background", "opacity"]) expect(decl(g, prop), prop).toBeUndefined();
    expect(decl(rule(".v-edge::before"), "background")).toBe("var(--sel)");
    expect(decl(rule(".v-edge:is(:hover, :focus-visible, .v-edge--drag)::before"), "opacity")).toBe("1");
    const r = rule(".v-edge--b > .v-edge-readout");
    expect(decl(r, "left")).toBe("50%");
    expect(px(decl(r, "top"))).toBe(8 + 6 + 8);
    expect(decl(r, "translate")).toBe("-50% 0");
    // Still hidden unless dragging: that rule matches on .v-edge.
    expect(decl(rule(".v-edge:not(.v-edge--drag) > .v-edge-readout"), "display")).toBe("none");
  });

  it("viewport edge readout: an ink pill 8 px past the grip, mono with tabular figures, only while dragging", () => {
    const r = rule(".v-edge-readout");
    expect(px(decl(r, "left"))).toBe(8 + 6 + 8);
    expect(px(decl(r, "height"))).toBe(18);
    expect(decl(r, "background")).toBe("var(--ink)");
    expect(decl(r, "color")).toBe("var(--on-ink)");
    expect(decl(r, "font")).toBe("var(--fw-medium) calc(11 * var(--v-px)) / 1 var(--mono)");
    expect(decl(r, "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(r, "white-space")).toBe("nowrap");
    expect(decl(r, "pointer-events")).toBe("none");
    expect(decl(rule(".v-edge:not(.v-edge--drag) > .v-edge-readout"), "display")).toBe("none");
    for (const [name, theme] of Object.entries(THEMES)) expect(contrast(colour(theme, "--on-ink"), colour(theme, "--ink")), name).toBeGreaterThanOrEqual(4.5);
  });

  it("Spread (FR-7, .v-spread): a 10 px bracket of 1.5 px ink-2, open at the foot, 4 px corners", () => {
    const s = rule(".v-spread");
    expect(decl(s, "position")).toBe("absolute");
    expect(decl(s, "box-sizing")).toBe("border-box");
    expect(px(decl(s, "height"))).toBe(10);
    expect(decl(s, "border")).toBe("calc(1.5 * var(--v-px)) solid var(--ink-2)");
    expect(decl(s, "border-bottom")).toBe("0");
    expect(decl(s, "border-radius")).toBe("calc(4 * var(--v-px)) calc(4 * var(--v-px)) 0 0");
    for (const [name, theme] of Object.entries(THEMES)) expect(contrast(colour(theme, "--ink-2"), colour(theme, "--canvas")), name).toBeGreaterThanOrEqual(3);
  });

  it("Spread label and Collapse: chip-sized (22 px, 6 px radius, 11 px) on opaque paper, centred on the line, 10 px in", () => {
    const l = rule(".v-spread > :is(.t, button)");
    expect(px(decl(l, "height"))).toBe(22);
    expect(px(decl(l, "border-radius"))).toBe(6);
    expect(decl(l, "padding")).toBe("0 calc(7 * var(--v-px))");
    // Centred on the 1.5 px top line: half the chip (11) and half the line (0.75) above the box's padding edge.
    expect(px(decl(l, "top"))).toBe(-11.75);
    expect(decl(l, "background")).toBe("var(--paper)");
    expect(decl(l, "box-shadow")).toBe("inset 0 0 0 var(--v-px) var(--line-strong)");
    expect(decl(l, "color")).toBe("var(--ink-2)");
    expect(decl(l, "font")).toBe("var(--fw-medium) calc(11 * var(--v-px)) / 1 var(--sans)");
    expect(decl(l, "border")).toBe("0");
    expect(decl(l, "margin")).toBe("0");
    expect(px(decl(rule(".v-spread > .t"), "left"))).toBe(10);
    expect(px(decl(rule(".v-spread > button"), "right"))).toBe(10);
    expect(decl(rule(".v-spread > button kbd"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-spread > button kbd"), "font")).toBe("var(--fw-medium) calc(10 * var(--v-px)) / 1 var(--mono)");
  });

  it("Collapse: a 24 px hit area (SY-2), hover and press fill, the kit focus ring raised, disabled dims", () => {
    const hit = rule(".v-spread > button::before");
    expect(decl(hit, "content")).toBe('""');
    expect(decl(hit, "position")).toBe("absolute");
    const [top] = decl(hit, "inset")!
      .split(" 0")[0]!
      .match(/^calc\((-?[\d.]+) \* var\(--v-px\)\)$/)!
      .slice(1)
      .map(Number);
    expect(22 - 2 * top!).toBeGreaterThanOrEqual(24);
    expect(decl(rule(".v-spread > button:hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".v-spread > button:active"), "background")).toBe("var(--fill-on)");
    const focus = rule(".v-spread > button:focus-visible");
    expect(decl(focus, "z-index")).toBe("1");
    expect(decl(focus, "outline")).toBe("none");
    expect(decl(focus, "box-shadow")).toBe("inset 0 0 0 var(--v-px) var(--line-strong), var(--focus-ring)");
    expect(decl(rule('.v-spread > button:is(:disabled, [aria-disabled="true"])'), "opacity")).toBe("0.45");
  });

  it("Spread text reads at 4.5:1 in light, OS dark and .e-dark, at rest, on hover and on press", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const grounds = { rest: "--paper", hover: "--fill-hover", press: "--fill-on" };
      for (const [state, ground] of Object.entries(grounds)) {
        const g = colour(theme, ground);
        const text = state === "rest" ? "--ink-2" : "--ink";
        expect(contrast(colour(theme, text), g), `${name} ${state} label`).toBeGreaterThanOrEqual(4.5);
      }
      // The key is a hint beside the word, on the resting paper and the hover fill.
      expect(contrast(colour(theme, "--muted"), colour(theme, "--paper")), `${name} key`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour(theme, "--muted"), colour(theme, "--fill-hover")), `${name} key hover`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("uses only the inspa tokens: no literal colour anywhere", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(\s*\d/);
    expect(css).not.toMatch(/(?<![-\w])(?:white|black)(?![-\w])/);
  });

  it("every token it reads is an inspa token, and every one that turns dark turns dark under .e-dark too", () => {
    expect(tokenProblems(css, ["--v-px", "--k-zoom"])).toEqual([]);
  });

  it("motion: only opacity moves, a 120 ms linear crossfade on the frame, and only without reduced motion", () => {
    const moving = rules(block(css, NO_PREF));
    expect([...moving.keys()]).toEqual([".v-frame"]);
    expect(decl(moving.get(".v-frame")!, "transition")).toBe("opacity var(--dur-fade) linear");
    // Outside that block nothing transitions or animates: hover, selection, the grip and the readout are instant.
    const rest = css.replace(NO_PREF + block(css, NO_PREF) + "}", "");
    expect(rest).not.toMatch(/\b(?:transition|animation)\s*:/);
    expect(css).not.toMatch(/@keyframes|animation\s*:/);
    expect(css.match(/@media/g)?.length).toBe(1);
  });
});
