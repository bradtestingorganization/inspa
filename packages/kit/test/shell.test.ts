// The v2 top islands and navigator (#417, #313, #597): @inspa/kit/shell.css draws the master doc's E07 islands and
// their parts (SH-7 to SH-14, SH-17; SH-15 the depth switch is gone, 29 Nov) and the E03 navigator, zoom menu, minimap
// and empty canvas (SH-4 to SH-6) from project/editor2.css, at E02's geometry (islands 40 px, 4 px inset, 12 px
// radius, sh-2; buttons 32 px), on the inspa tokens only, light and dark.
// Parses the stylesheet: vitest stubs CSS imports. Sizes are resolved through the tokens to pixels.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const source = readFileSync(join(kit, "shell.css"), "utf8");
const css = strip(source);
const tokens = strip(readFileSync(join(kit, "tokens.css"), "utf8"));
const tokensDark = strip(readFileSync(join(kit, "tokens-dark.css"), "utf8"));

/** The body of the first block that opens right after `head`, matched by brace depth. */
function block(src: string, head: string): string {
  const start = src.indexOf(head);
  if (start < 0) return "";
  const open = src.indexOf("{", start + head.length - 1);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open + 1, i);
  }
  throw new Error(`unbalanced braces after ${head}`);
}
/** Top-level rules (selector -> declarations), outside every at-rule. */
function rules(src: string): Map<string, string> {
  const out = new Map<string, string>();
  let depth = 0;
  let start = 0;
  let open = 0;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === "{" && depth++ === 0) open = i;
    else if (src[i] === "}" && --depth === 0) {
      const head = src.slice(start, open).trim();
      if (!head.startsWith("@")) out.set(head.replace(/\s+/g, " "), src.slice(open + 1, i));
      start = i + 1;
    } else if (src[i] === ";" && depth === 0) start = i + 1;
  }
  return out;
}
const top = rules(css);
const rule = (sel: string, from: Map<string, string> = top) => {
  const body = from.get(sel);
  if (body === undefined) throw new Error(`no rule ${sel}`);
  return body;
};
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`))?.[1]?.trim();
/** Every block's body that opens with `head` (the mark's and the shell parts' motion each have their own). */
function blocks(src: string, head: string): string[] {
  const out: string[] = [];
  for (let at = src.indexOf(head); at >= 0; at = src.indexOf(head, at + 1)) out.push(block(src.slice(at), head));
  return out;
}
const noPrefBodies = blocks(css, "@media (prefers-reduced-motion: no-preference) {");
const noPref = new Map(noPrefBodies.flatMap((b) => [...rules(b)]));

/** Custom properties declared in a block. */
function props(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1]!, m[2]!.trim());
  return out;
}
const lightRoot = props(block(tokens, ":root {"));
const darkRoot = props(block(block(tokens, "@media (prefers-color-scheme: dark) {"), ":root {"));
const eDark = props(rule(".e-dark", rules(tokensDark)));

/** A declared length in px, with var() resolved through the light tokens. */
function px(value: string | undefined): number {
  if (value === undefined) throw new Error("no value");
  const v = value.replace(/var\((--[\w-]+)\)/g, (_, n: string) => lightRoot.get(n) ?? `<${n}?>`).trim();
  const m = v.match(/^(-?[\d.]+)px$/);
  if (!m) throw new Error(`not a px length: ${value} -> ${v}`);
  return Number(m[1]);
}

// Colours, for contrast: a token's value in a theme, a color-mix of tokens laid over the island's paper.
type Rgb = [number, number, number];
type Theme = "light" | "dark";
const raw = (name: string, theme: Theme): string => {
  const v = (theme === "dark" ? darkRoot.get(name) : undefined) ?? lightRoot.get(name);
  if (!v) throw new Error(`no ${theme} ${name}`);
  return v;
};
function rgba(c: string): [number, number, number, number] {
  const hex = c.match(/^#([0-9a-f]{6})$/i)?.[1];
  if (hex) return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16), 1];
  const fn = c.match(/^rgba?\(([^)]+)\)$/)?.[1];
  if (fn) {
    const [r, g, b, a = "1"] = fn.split(",").map((s) => s.trim());
    return [Number(r), Number(g), Number(b), Number(a)];
  }
  throw new Error(`can't parse ${c}`);
}
const over = (c: string | [number, number, number, number], bg: Rgb): Rgb => {
  const [r, g, b, a] = typeof c === "string" ? rgba(c) : c;
  return [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a)];
};
/** A colour as the stylesheet writes it (`var(--x)` or `color-mix(in srgb, var(--x) N%, var(--y) | transparent)`), on `bg`. */
function paint(value: string, theme: Theme, bg: Rgb): Rgb {
  const one = value.match(/^var\((--[\w-]+)\)$/)?.[1];
  if (one) return over(raw(one, theme), bg);
  const mix = value.match(/^color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, (?:var\((--[\w-]+)\)|transparent)\)$/);
  if (!mix) throw new Error(`can't paint ${value}`);
  const t = Number(mix[2]) / 100;
  const a = over(raw(mix[1]!, theme), bg);
  const b = mix[3] ? over(raw(mix[3], theme), bg) : bg;
  return [0, 1, 2].map((i) => a[i]! * t + b[i]! * (1 - t)) as Rgb;
}
const lum = (c: Rgb) =>
  c
    .map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    })
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
const paper = (theme: Theme) => over(raw("--paper", theme), [255, 255, 255]);
/** The floating ground popovers sit on (--float: paper in light, --raised in dark). */
const float = (theme: Theme): Rgb => {
  const v = raw("--float", theme);
  const alias = v.match(/^var\((--[\w-]+)\)$/)?.[1];
  return over(alias ? raw(alias, theme) : v, [255, 255, 255]);
};
/** A text colour as the stylesheet writes it, on a ground. */
const textOn = (value: string, theme: Theme, ground: Rgb) => contrast(paint(value, theme, ground), ground);
/** A rule's text colour on its own background, both over the island's paper. */
function ruleContrast(sel: string, theme: Theme, bgSel = sel): number {
  const ground = paint(decl(rule(bgSel), "background")!, theme, paper(theme));
  return contrast(paint(decl(rule(sel), "color")!, theme, ground), ground);
}

describe("@inspa/kit shell v2 (#417)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./shell.css"]).toBe("./shell.css");
    expect(pkg.files).toContain("shell.css");
  });

  it("island (SH-7, SH-13): 40 px tall, 4 px inset, 2 px gap, 12 px radius, sh-2 on paper; pinned 12 px from a corner", () => {
    const isl = rule(".v-isl");
    expect(px(decl(isl, "height"))).toBe(40);
    expect(px(decl(isl, "padding"))).toBe(4);
    expect(px(decl(isl, "gap"))).toBe(2);
    expect(px(decl(isl, "border-radius"))).toBe(12);
    expect(decl(isl, "box-sizing")).toBe("border-box");
    expect(decl(isl, "background")).toBe("var(--paper)");
    expect(decl(isl, "box-shadow")).toBe("var(--sh-2)");
    // 40 - 2 x 4 = 32: the buttons sit flush.
    expect(px(decl(isl, "height")) - 2 * px(decl(isl, "padding"))).toBe(32);
    expect(rule(".v-tl")).toMatch(/position:\s*absolute;\s*left:\s*12px;\s*top:\s*12px;/);
    expect(rule(".v-tr")).toMatch(/position:\s*absolute;\s*right:\s*12px;\s*top:\s*12px;/);
    expect(rule(".v-br")).toMatch(/position:\s*absolute;\s*right:\s*12px;\s*bottom:\s*12px;/);
  });

  it("icon button: 32 px, 8 px radius, 16 px glyph; --on on the pressed fill, --ink solid", () => {
    const ib = rule(".v-ib");
    expect(px(decl(ib, "width"))).toBe(32);
    expect(px(decl(ib, "height"))).toBe(32);
    expect(px(decl(ib, "border-radius"))).toBe(8);
    expect(decl(ib, "color")).toBe("var(--ink-2)");
    expect(px(decl(rule(".v-ib svg"), "width"))).toBe(16);
    expect(px(decl(rule(".v-ib svg"), "height"))).toBe(16);
    const on = rule(':is(.v-ib--on, .v-ib[aria-pressed="true"]), :is(.v-ib--on, .v-ib[aria-pressed="true"]):is(:hover, :active)');
    expect(decl(on, "background")).toBe("var(--fill-on)");
    expect(decl(on, "color")).toBe("var(--ink)");
    const ink = rule('.v-ib--ink, .v-ib--ink:is(:hover, :active, [aria-expanded="true"])');
    expect(decl(ink, "background")).toBe("var(--ink)");
    expect(decl(ink, "color")).toBe("var(--on-ink)");
  });

  it("count badge: 16 px, mono 10 px, on --note (or ink), ringed in paper", () => {
    const c = rule(".v-count");
    expect(px(decl(c, "height"))).toBe(16);
    expect(px(decl(c, "min-width"))).toBe(16);
    expect(decl(c, "font")).toBe("var(--fw-semibold) 10px / 16px var(--mono)");
    expect(decl(c, "background")).toBe("var(--note)");
    expect(decl(c, "color")).toBe("var(--on-note)");
    expect(decl(c, "box-shadow")).toBe("0 0 0 2px var(--paper)");
    expect(decl(rule(".v-count--ink"), "background")).toBe("var(--ink)");
    expect(decl(rule(".v-count--ink"), "color")).toBe("var(--on-ink)");
  });

  it("text button: 32 px, 10 px padding, 13 px; .m muted, b semibold truncating at 180 px; --primary, --fill, --off; 1 x 20 divider", () => {
    const tb = rule(".v-tb");
    expect(px(decl(tb, "height"))).toBe(32);
    expect(decl(tb, "padding")).toBe("0 10px");
    expect(px(decl(tb, "font-size"))).toBe(13);
    expect(px(decl(tb, "border-radius"))).toBe(8);
    expect(decl(rule(".v-tb .m"), "color")).toBe("var(--muted)");
    const b = rule(".v-tb b");
    expect(decl(b, "font-weight")).toBe("var(--fw-semibold)");
    expect(decl(b, "max-width")).toBe("180px");
    expect(decl(b, "text-overflow")).toBe("ellipsis");
    expect(decl(rule(".v-tb .n"), "font-variant-numeric")).toBe("tabular-nums");
    const primary = rule(".v-tb--primary");
    expect(decl(primary, "background")).toBe("var(--ink)");
    expect(decl(primary, "color")).toBe("var(--on-ink)");
    expect(decl(primary, "font-weight")).toBe("var(--fw-semibold)");
    expect(decl(rule(".v-tb--fill"), "background")).toBe("var(--fill)");
    expect(decl(rule(".v-tb--off"), "color")).toBe("var(--muted)");
    // SH-17: with nothing to send, "Send to dev" in fill, disabled; it still takes hover, so its tooltip can say why.
    const off = rule('.v-tb--primary:is(:disabled, [aria-disabled="true"]), .v-tb--primary:is(:disabled, [aria-disabled="true"]):is(:hover, :active)');
    expect(decl(off, "background")).toBe("var(--fill)");
    expect(decl(off, "color")).toBe("var(--muted)");
    expect(decl(off, "pointer-events")).toBeUndefined();
    const div = rule(".v-div");
    expect(px(decl(div, "width"))).toBe(1);
    expect(px(decl(div, "height"))).toBe(20);
    expect(decl(div, "background")).toBe("var(--line)");
  });

  it("the mark (SH-8): a 32 px button with a 22 px mark, ink at rest, the spark gradient while an agent works", () => {
    const m = rule(".v-mark");
    expect(px(decl(m, "width"))).toBe(32);
    expect(px(decl(m, "height"))).toBe(32);
    expect(px(decl(rule(".v-mark :is(img, svg)"), "width"))).toBe(22);
    expect(px(decl(rule(".v-mark :is(img, svg)"), "height"))).toBe(22);
    expect(decl(rule(".v-mark-back, .v-mark-spiral"), "stroke")).toBe("var(--ink)");
    expect(decl(rule(".v-mark-sel"), "stroke")).toBe("var(--sel)");
    expect(decl(rule(".v-mark-stop1"), "stop-color")).toBe("var(--spark-1)");
    expect(decl(rule(".v-mark-stop2"), "stop-color")).toBe("var(--spark-2)");
    expect(decl(rule(".v-mark-stop3"), "stop-color")).toBe("var(--spark-3)");
    const working = rule(":is(.v-mark--working, .v-mark[data-working]) .v-mark-spiral");
    expect(decl(working, "stroke")).toBe("var(--v-mark-spark, url(#v-mark-spark))");
    // The spiral's measured length (pi x 35.4) as the dash; nothing transforms (#570, Rule 29 Nov).
    expect(decl(working, "--v-mark-len")).toBe("111.2");
    expect(decl(working, "stroke-dasharray")).toBe("var(--v-mark-len) var(--v-mark-len)");
    expect(working).not.toMatch(/transform/);
  });

  it("the working mark winds its line (stroke-dashoffset) from the centre, 2.4 s ease-in-out, never rotating; still under reduce", () => {
    expect(decl(rule(":is(.v-mark--working, .v-mark[data-working]) .v-mark-spiral", noPref), "animation")).toBe("v-wind 2.4s var(--ease-in-out) infinite");
    const wind = block(css, "@keyframes v-wind {");
    expect([...wind.matchAll(/([\w-]+)\s*:/g)].map((m) => m[1])).toEqual(["stroke-dashoffset", "stroke-dashoffset"]);
    // No mark or spiral is ever transformed or rotated (the zoom menu and minimap scale from their corner, #604).
    expect(css).not.toMatch(/rotate\(/);
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (/v-mark/.test(m[1])) expect(m[2]).not.toMatch(/transform/);
    for (const [sel, body] of [...noPref].map(([s, b]) => [s, b] as const)) if (/v-mark/.test(sel)) expect(body).not.toMatch(/transform/);
    // Outside no-preference nothing animates or transitions, so under reduce the spark spiral stands still.
    const outside = noPrefBodies.reduce((s, b) => s.replace(b, ""), css);
    expect(outside).not.toMatch(/\b(?:transition|animation)\s*:/);
    expect(css).not.toMatch(/\btransition\s*:/);
  });

  it("app status (SH-10): a 24 px pill, 11 px semibold, a 7 px dot in the text colour, seven states", () => {
    const s = rule(".v-status");
    expect(px(decl(s, "height"))).toBe(24);
    expect(decl(s, "padding")).toBe("0 8px");
    expect(decl(s, "border-radius")).toBe("var(--r-pill)");
    expect(decl(s, "font")).toBe("var(--fw-semibold) var(--fs-label) / var(--lh-label) var(--sans)");
    expect(lightRoot.get("--fs-label")).toBe("11px");
    const dot = rule(".v-dot");
    expect(px(decl(dot, "width"))).toBe(7);
    expect(px(decl(dot, "height"))).toBe(7);
    expect(decl(dot, "background")).toBe("currentColor");
    const states: Record<string, [string, string]> = {
      ".v-status--live": ["color-mix(in srgb, var(--live) 10%, transparent)", "var(--live-text)"], // Running
      ".v-status--off": ["var(--fill)", "var(--muted)"], // Starting, Stopped
      ".v-status--reload": ["var(--sel-soft)", "var(--sel-text)"], // Reloading
      ".v-status--err": ["var(--danger-soft)", "var(--danger)"], // Build broken
      ".v-status--preview": ["var(--fill)", "var(--ink-2)"], // Preview
      ".v-status--warn": ["var(--warn-soft)", "var(--warn-text)"], // Relay lost
    };
    for (const [sel, [bg, fg]] of Object.entries(states)) {
      expect(decl(rule(sel), "background"), sel).toBe(bg);
      expect(decl(rule(sel), "color"), sel).toBe(fg);
    }
  });

  it("status text passes AA (4.5:1) at 11 px on its tint over the island's paper, light and dark", () => {
    for (const theme of ["light", "dark"] as const) {
      for (const sel of [".v-status--live", ".v-status--off", ".v-status--reload", ".v-status--err", ".v-status--preview", ".v-status--warn"]) {
        expect(ruleContrast(sel, theme), `${sel} ${theme}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("segmented control (.v-seg, the fidelity dial and runs filter): a 2 px padded fill track of 28 px items; .on on paper", () => {
    const seg = rule(".v-seg");
    expect(px(decl(seg, "padding"))).toBe(2);
    expect(px(decl(seg, "gap"))).toBe(2);
    expect(decl(seg, "background")).toBe("var(--fill)");
    const item = rule(".v-seg > *");
    expect(px(decl(item, "height"))).toBe(28);
    expect(decl(item, "padding")).toBe("0 10px");
    expect(px(decl(item, "font-size"))).toBe(12);
    // 28 + 2 x 2 = 32: the switch is a button's height.
    expect(px(decl(item, "height")) + 2 * px(decl(seg, "padding"))).toBe(32);
    const on = rule('.v-seg > :is(.on, [aria-pressed="true"], [aria-checked="true"])');
    expect(decl(on, "background")).toBe("var(--paper)");
    expect(decl(on, "box-shadow")).toBe("var(--sh-1)");
    expect(decl(on, "color")).toBe("var(--ink)");
    for (const theme of ["light", "dark"] as const) expect(ruleContrast(".v-seg > *", theme, ".v-seg")).toBeGreaterThanOrEqual(4.5);
  });

  it("presence (SH-14): 26 px avatars overlapped 6 px, a 2 px paper ring, initials readable on each teammate colour", () => {
    const av = rule(".v-av");
    expect(px(decl(av, "width"))).toBe(26);
    expect(px(decl(av, "height"))).toBe(26);
    expect(decl(av, "box-shadow")).toBe("0 0 0 2px var(--paper)");
    expect(decl(av, "background")).toBe("var(--v-person)");
    expect(decl(av, "color")).toBe("var(--v-on-person)");
    expect(px(decl(rule(".v-avs > .v-av + .v-av"), "margin-left"))).toBe(-6);
    for (const n of [1, 2, 3, 4]) {
      const body = n === 1 ? av : rule(`.v-av[data-person="${n}"]`);
      expect(decl(body, "--v-person")).toBe(`var(--person-${n})`);
      expect(decl(body, "--v-on-person")).toBe(`var(--on-person-${n})`);
      // Initials are 10 px: AA text, in both themes (the person colours are the same in both).
      for (const theme of ["light", "dark"] as const) {
        const bg = over(raw(`--person-${n}`, theme), paper(theme));
        expect(contrast(over(raw(`--on-person-${n}`, theme), bg), bg), `person ${n} ${theme}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(decl(rule(".v-av--agent"), "background")).toBe("conic-gradient(var(--spark-1), var(--spark-2), var(--spark-3), var(--spark-1))");
    expect(decl(rule(".v-av--idle"), "opacity")).toBe("0.6");
    expect(decl(rule(".v-av--follow"), "box-shadow")).toBe("0 0 0 2px var(--paper), 0 0 0 4px var(--live)");
    for (const theme of ["light", "dark"] as const) expect(ruleContrast(".v-av--more", theme)).toBeGreaterThanOrEqual(4.5);
  });

  it("navigator (SH-4): the zoom readout is 12 px mono with tabular figures, at a fixed width", () => {
    const z = rule(".v-nav-zoom");
    expect(decl(z, "font-family")).toBe("var(--mono)");
    expect(px(decl(z, "font-size"))).toBe(12);
    expect(decl(z, "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(z, "padding")).toBe("0 6px");
    expect(px(decl(z, "min-width"))).toBeGreaterThanOrEqual(52);
  });

  it("badges and the Behaviour-change dot read on their grounds, light and dark", () => {
    for (const theme of ["light", "dark"] as const) {
      expect(ruleContrast(".v-count", theme)).toBeGreaterThanOrEqual(4.5);
      expect(ruleContrast(".v-count--ink", theme)).toBeGreaterThanOrEqual(4.5);
      expect(ruleContrast(".v-tb--primary", theme)).toBeGreaterThanOrEqual(4.5);
      // A non-text mark on the ink primary: 3:1 (WCAG 1.4.11).
      const ink = paint("var(--ink)", theme, paper(theme));
      const dot = paint(decl(rule(".v-tb--primary .v-dot"), "background")!, theme, ink);
      expect(contrast(dot, ink), theme).toBeGreaterThanOrEqual(3);
    }
  });

  it("states: hover and press are instant fills, focus is the kit ring, disabled dims and takes no input", () => {
    expect(decl(rule(".v-ib:hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule('.v-ib:is(:active, [aria-expanded="true"])'), "background")).toBe("var(--fill-on)");
    expect(decl(rule(".v-tb:hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule('.v-tb:is(:active, [aria-expanded="true"])'), "background")).toBe("var(--fill-on)");
    expect(decl(rule('.v-tb--primary:is(:hover, :active, [aria-expanded="true"])'), "background")).toBe("var(--ink-2)");
    expect(decl(rule(".v-mark:hover"), "background")).toBe("var(--fill-hover)");
    const focus = rule(":is(.v-ib, .v-tb, .v-mark, .v-status, .v-av, .v-seg > *):focus-visible");
    expect(decl(focus, "box-shadow")).toBe("var(--focus-ring)");
    expect(decl(focus, "outline")).toBe("none");
    const disabled = rule(':is(.v-ib, .v-tb:not(.v-tb--primary), .v-mark, .v-seg > *):is(:disabled, [aria-disabled="true"])');
    expect(decl(disabled, "opacity")).toBe("0.45");
    expect(decl(disabled, "pointer-events")).toBe("none");
  });

  it("SH-15 is gone and the words are 29 Nov's: no depth switch role, no Hand off", () => {
    expect(source).not.toMatch(/Hand off/);
    expect(source).not.toMatch(/\.v-seg\s+the depth switch/);
    // .v-seg stays: the fidelity dial (FR-18) and the runs filter use it.
    expect(top.has(".v-seg")).toBe(true);
  });

  it("Send to dev (SH-17): the label slot holds the widest label, so Open pull request and Make it real never jump", () => {
    expect(decl(rule(".v-swap"), "display")).toBe("inline-grid");
    expect(decl(rule(".v-swap > *"), "grid-area")).toBe("1 / 1");
    expect(decl(rule(".v-swap > :not(.on)"), "visibility")).toBe("hidden");
    for (const theme of ["light", "dark"] as const) {
      // 0 changes: muted text on the fill, AA at 13 px.
      const fill = paint("var(--fill)", theme, paper(theme));
      expect(textOn("var(--muted)", theme, fill), theme).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("session chip (SH-11): the branch in 12 px mono, an 11 px muted tabular behind count, warn in conflict; the popover", () => {
    const m = rule(".v-session .m");
    expect(decl(m, "font-family")).toBe("var(--mono)");
    expect(px(decl(m, "font-size"))).toBe(12);
    const n = rule(".v-session-n");
    expect(px(decl(n, "font-size"))).toBe(11);
    expect(decl(n, "color")).toBe("var(--muted)");
    expect(decl(n, "font-variant-numeric")).toBe("tabular-nums");
    const conflict = rule('.v-session[data-conflict], .v-session[data-conflict]:is(:hover, :active, [aria-expanded="true"])');
    expect(decl(conflict, "background")).toBe("var(--warn-soft)");
    expect(decl(rule(".v-session[data-conflict] :is(svg, .m, .v-session-n)"), "color")).toBe("var(--warn-text)");
    expect(decl(rule(".v-pop--session .t"), "font-family")).toBe("var(--mono)");
    expect(decl(rule(".v-pop--session .v-li--danger"), "color")).toBe("var(--danger)");
    // Scoped to this ticket's popovers, so the share link's and the inspector's .v-pop rows are untouched.
    expect([...top.keys()].filter((k) => /(^|[\s,])\.v-pop \.v-li/.test(k))).toEqual([]);
    for (const theme of ["light", "dark"] as const) {
      expect(textOn("var(--muted)", theme, paper(theme)), `behind ${theme}`).toBeGreaterThanOrEqual(4.5);
      const soft = paint("var(--warn-soft)", theme, paper(theme));
      expect(textOn("var(--warn-text)", theme, soft), `conflict ${theme}`).toBeGreaterThanOrEqual(4.5);
      expect(textOn("var(--danger)", theme, float(theme)), `reset ${theme}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("History (SH-12): the count crossfades in when a step lands, only without reduced motion", () => {
    expect(decl(rule(".v-hist .n"), "color")).toBe("var(--ink-2)");
    expect(decl(rule(".v-hist .n[data-tick]", noPref), "animation")).toBe("v-tick var(--dur-2) linear");
    expect(css).toMatch(/@keyframes v-tick\s*\{\s*from\s*\{\s*opacity:\s*0;\s*\}\s*\}/);
    expect(lightRoot.get("--dur-2")).toBe("140ms");
  });

  it("project popover (SH-9): an 84 px key column at 12 px, muted keys, mono dev server, a not-found fact with a fix", () => {
    const f = rule(".v-facts");
    expect(decl(f, "display")).toBe("grid");
    expect(decl(f, "grid-template-columns")).toBe("84px minmax(0, 1fr)");
    expect(px(decl(f, "font-size"))).toBe(12);
    expect(decl(rule(".v-facts .k"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-facts .mono"), "font-family")).toBe("var(--mono)");
    expect(decl(rule(".v-facts .nf"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-facts .nf :is(a, button)"), "color")).toBe("var(--sel-text)");
    expect(decl(rule(":is(.v-pop--session, .v-pop--project) .v-li .r"), "color")).toBe("var(--muted)");
    expect(px(decl(rule(".v-pop-sep"), "height"))).toBe(1);
    for (const theme of ["light", "dark"] as const) {
      for (const c of ["var(--muted)", "var(--ink)", "var(--sel-text)"]) {
        expect(textOn(c, theme, float(theme)), `${c} ${theme}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("presence (SH-14): the hover card on the floating ground, the follow ring green, idle at 60%", () => {
    const card = rule(".v-avcard");
    expect(decl(card, "background")).toBe("var(--float)");
    expect(decl(card, "box-shadow")).toBe("var(--sh-3)");
    expect(decl(rule(".v-avcard b"), "font-weight")).toBe("var(--fw-semibold)");
    expect(decl(rule(".v-avcard .m"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-av--follow"), "box-shadow")).toContain("var(--live)");
    expect(decl(rule(".v-av--idle"), "opacity")).toBe("0.6");
  });

  it("zoom menu (SH-4): 220 px from the navigator's right edge, 8 px above it, above the map when it's open", () => {
    const z = rule(".v-menu--zoom");
    expect(px(decl(z, "right"))).toBe(12);
    // The navigator: 12 px from the bottom, 40 px tall, then an 8 px gap.
    expect(px(decl(z, "bottom"))).toBe(12 + 40 + 8);
    expect(px(decl(z, "width"))).toBe(220);
    expect(decl(z, "transform-origin")).toBe("100% 100%");
    // Over the 168 px map, with the same 8 px gap.
    expect(px(decl(rule(".v-menu--zoom[data-over-map]"), "bottom"))).toBe(60 + 168 + 8);
    expect(decl(rule(":is(.v-menu--zoom, .v-map)", noPref), "animation")).toBe("v-open var(--dur-1) var(--ease-out)");
    expect(lightRoot.get("--dur-1")).toBe("80ms");
    expect(css).toMatch(/@keyframes v-open\s*\{\s*from\s*\{\s*opacity:\s*0;\s*transform:\s*scale\(0\.97\);\s*\}\s*\}/);
  });

  it("minimap (SH-5): 232 x 168 above the navigator, never scrolls; frames, drafts, crashes, your view and teammates'", () => {
    const m = rule(".v-map");
    expect(px(decl(m, "width"))).toBe(232);
    expect(px(decl(m, "height"))).toBe(168);
    expect(px(decl(m, "bottom"))).toBe(60);
    expect(px(decl(m, "right"))).toBe(12);
    expect(decl(m, "overflow")).toBe("hidden");
    expect(decl(rule(".v-map-area"), "overflow")).toBe("hidden");
    const fr = rule(".v-map-fr");
    expect(decl(fr, "background")).toBe("var(--white)");
    expect(decl(fr, "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
    expect(decl(rule(".v-map-fr[data-draft]"), "background")).toMatch(/^repeating-linear-gradient\(135deg/);
    expect(decl(rule(".v-map-fr[data-crashed]"), "box-shadow")).toBe("inset 0 0 0 1.5px var(--danger)");
    expect(decl(rule(".v-map-view"), "border")).toBe("1.5px solid var(--ink)");
    for (const n of [1, 2, 3, 4]) expect(decl(rule(`.v-map-view[data-person="${n}"]`), "border-color")).toBe(`var(--person-${n})`);
    expect(px(decl(rule(".v-map-area > .v-ring"), "width"))).toBe(10);
    const cap = rule(".v-map-cap");
    expect(decl(cap, "color")).toBe("var(--muted)");
    expect(px(decl(cap, "font-size"))).toBe(11);
  });

  it("empty canvas (SH-6): the card centred at 380 px with its actions; the app stopped dims snapshots to 60%", () => {
    const e = rule(".v-card--empty");
    expect(decl(e, "position")).toBe("absolute");
    expect(decl(e, "left")).toBe("50%");
    expect(decl(e, "top")).toBe("50%");
    expect(decl(e, "transform")).toBe("translate(-50%, -50%)");
    expect(px(decl(e, "width"))).toBe(380);
    expect(decl(rule(".v-card--empty .a"), "display")).toBe("flex");
    expect(decl(rule(".v-stopped"), "opacity")).toBe("0.6");
  });

  it("uses only the inspa tokens: no raw colour, and every token is defined in light, OS dark and .e-dark", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b(?![-\w])/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(/i);
    // --v-* are the parts' own properties (the avatar's person pair, the mark's gradient hook), not tokens.
    const used = new Set([...css.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!).filter((n) => !n.startsWith("--v-")));
    expect([...new Set([...css.matchAll(/var\((--v-[\w-]+)/g)].map((m) => m[1]))].sort()).toEqual([
      "--v-mark-len",
      "--v-mark-spark",
      "--v-on-person",
      "--v-person",
    ]);
    expect(used.size).toBeGreaterThan(20);
    for (const name of used) {
      expect(lightRoot.has(name), `${name} in tokens.css :root`).toBe(true);
      // A token the dark theme changes is changed in both dark sheets (the OS block and .e-dark), so it can't drift.
      // The focus ring is an alias of --paper and --sel: :root resolves it for the OS theme, .e-dark declares it again.
      if (name === "--focus-ring") expect(eDark.has(name)).toBe(true);
      else if (darkRoot.has(name) || eDark.has(name)) {
        expect(darkRoot.has(name), `${name} in the dark block`).toBe(true);
        expect(eDark.has(name), `${name} in .e-dark`).toBe(true);
      }
    }
    // Every colour the parts paint with changes in dark (or is the same in both on purpose: the teammate colours).
    for (const name of used) {
      if (
        /^--(?:paper|ink|ink-2|muted|on-ink|fill|fill-hover|fill-on|line|sel|sel-soft|sel-text|live|live-text|warn|warn-soft|warn-text|danger|danger-soft|note|on-note|spark-[123]|sh-[12])$/.test(
          name,
        )
      ) {
        expect(eDark.has(name), `${name} has a .e-dark value`).toBe(true);
      }
    }
  });
});
