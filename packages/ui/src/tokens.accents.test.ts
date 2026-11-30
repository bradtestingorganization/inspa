// Y2K as accents only (#908): the chrome is calm and neutral so the user's product is the brightest thing on
// screen. The holo palette is gone; the primary button is solid ink (Ink, #1324); a gradient appears only where
// https://inspa.app/docs/design-system.html allows one (the logo mark, the Hand off shimmer, and two neutral patterns).
// Parses the CSS itself: vitest stubs CSS imports (even ?raw) to an empty string.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { guardedCss, readCss, rootTokens } from "./test/css.js";

// Not `new URL(...)`: in jsdom that is jsdom's URL class, which node's fileURLToPath rejects.
const here = dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(join(here, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const css = readCss("tokens.css").replace(/\/\*[\s\S]*?\*\//g, "");

/** The body of the first `{...}` block after `from`, with nested braces balanced. */
function blockAfter(src: string, from: number): string {
  const open = src.indexOf("{", from);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open + 1, i);
  }
  throw new Error("unbalanced braces in tokens.css");
}

function declarations(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1]!, m[2]!.trim());
  return out;
}

const light = rootTokens("light");
const darkOnly = rootTokens("dark");
const dark = new Map([...light, ...darkOnly]);
const themes = { light, dark } as const;

function resolve(value: string, vars: Map<string, string>, depth = 0): string {
  if (depth > 10) throw new Error(`var() cycle at ${value}`);
  const m = /^var\((--[\w-]+)\)$/.exec(value.trim());
  if (!m) return value.trim();
  const next = vars.get(m[1]!);
  if (next === undefined) throw new Error(`${m[1]} is not defined`);
  return resolve(next, vars, depth + 1);
}

function rgb(colour: string): [number, number, number] {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(colour);
  if (hex) {
    const h = hex[1]!.length === 3 ? [...hex[1]!].map((c) => c + c).join("") : hex[1]!;
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
  }
  const fn = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[,/]\s*([\d.]+%?))?\s*\)$/i.exec(colour);
  if (fn) {
    if (fn[4] !== undefined && parseFloat(fn[4]) < (fn[4].endsWith("%") ? 100 : 1)) {
      throw new Error(`translucent colour ${colour}: contrast depends on what is underneath, use an opaque colour`);
    }
    return [Number(fn[1]), Number(fn[2]), Number(fn[3])];
  }
  throw new Error(`unsupported colour ${colour}`);
}

function luminance(colour: string): number {
  const [r, g, b] = rgb(colour).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Every top-level and @media-nested rule as [selector, body]. */
function rules(src: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const walk = (s: string) => {
    let i = 0;
    while (i < s.length) {
      const open = s.indexOf("{", i);
      if (open < 0) break;
      const selector = s.slice(i, open).trim();
      let depth = 0;
      let close = open;
      for (; close < s.length; close++) {
        if (s[close] === "{") depth++;
        else if (s[close] === "}" && --depth === 0) break;
      }
      const body = s.slice(open + 1, close);
      if (selector.startsWith("@media") || selector.startsWith("@supports")) walk(body);
      else out.push([selector, body]);
      i = close + 1;
    }
  };
  walk(src.replace(/@import[^;]+;/g, ""));
  return out;
}

const PRIMARY = ".ip-handoff, .ip-submit, .ip-pick, .ip-replace-apply";

/**
 * The only rules allowed to paint a gradient (https://inspa.app/docs/design-system.html, "Where accents may appear").
 * The logo mark draws its handles with gradients; the Hand off shimmer is the one Y2K moment; the image picker
 * checkerboard, the pending-tile stripes and the Scratch badge's hatch (fill and paper, #132) are neutral patterns, not colour.
 */
const GRADIENT_ALLOWED = [
  /^\.ip-logo-mark$/,
  /\.ip-sheet-result:has\(\[data-testid="pr-url"\]\)::after/,
  /^\.ip-image-choice img$/,
  /^\.ip-tile-preview--pending$/,
  /^\.ip-kit-badge--scratch$/,
  // The master doc's own patterns (E03): the canvas's 1 px dot grid (SH-1) and the minimap's hatched draft (SH-5).
  /^\.ip-canvas-space$/,
  /^\.ip-map-fr\[data-draft\]$/,
];

/** Stylesheets the gradient check has never read, each with why. Only ever shrinks; a new stylesheet is not added here. */
const GRADIENT_NOT_GUARDED: Record<string, string> = {
  "tokens.css": "defines --ip-shimmer, the one gradient token (checked above)",
  "theme-force.css": "generated from tokens.css (theme-force.test.ts): it copies --ip-shimmer for the pinned chrome theme",
  "changes.css": "the Y2K kit (#1324), moved from ink.css (#26): the burst on a change that just landed, drawn with gradients; ink.test.ts guards it",
  "live-mark.css": "the Y2K kit (#1324), moved from ink.css (#26): the live mark's spark spiral (#133), drawn with a gradient; ink.test.ts guards it",
  "omnibar.css": "the Y2K kit (#1324), moved from ink.css (#26): the wheel's lit slice, drawn with gradients; ink.test.ts guards it",
  "pending.css":
    "the Y2K kit (#1324), moved from ink.css (#26): the generating frame, the dither and the screen ghost, drawn with gradients; ink.test.ts guards it",
  "spark.css":
    "the Y2K kit (#1324), moved from ink.css (#26): the comet, the shimmer, the sweeps, the sparkle burst and the splash, drawn with gradients; ink.test.ts guards it",
  "y2k.css": "the Y2K kit (#1324), moved from ink.css (#26): the sticker's foil and the marquee, drawn with gradients; ink.test.ts guards it",
  "skeleton.css": "outside this check since it landed (#908): the skeleton sweep is a neutral --ip-hover gradient (#1152)",
};

describe("Y2K as accents only (#908)", () => {
  it("removes the holo palette and chrome gradients from tokens.css", () => {
    for (const vars of Object.values(themes)) {
      for (const name of vars.keys()) expect(name, "holo/grad tokens are gone").not.toMatch(/^--ip-(holo|grad|on-grad)/);
    }
  });

  it("keeps --ip-shimmer as the only gradient token", () => {
    for (const vars of Object.values(themes)) {
      const gradients = [...vars].filter(([, v]) => /gradient\(/.test(v)).map(([k]) => k);
      expect(gradients).toEqual(["--ip-shimmer"]);
    }
  });

  it("the primary button is a solid ink fill (Ink, #1324): not the accent, not a gradient", () => {
    const kit = rules(read("kit.css"));
    const primary = kit.find(([sel]) => sel === PRIMARY);
    expect(primary, "the primary rule in kit.css").toBeDefined();
    expect(primary![1]).toMatch(/background:\s*var\(--ip-primary\)\s*;/);
    const hover = kit.find(([sel]) => sel.startsWith(`:is(${PRIMARY}):hover`));
    expect(hover![1]).toMatch(/background:\s*var\(--ip-primary-hover\)\s*;/);
    // Blue means selected: no kit rule paints a control with the accent as a fill.
    for (const [sel, body] of kit) expect(body, sel).not.toMatch(/background(-color)?:\s*var\(--ip-accent(-hover)?\)/);
  });

  for (const [theme, vars] of Object.entries(themes)) {
    it(`${theme}: --ip-on-primary keeps AA (4.5:1) on the ink primary and its hover`, () => {
      const text = resolve(vars.get("--ip-on-primary")!, vars);
      for (const bg of ["--ip-primary", "--ip-primary-hover"]) {
        const fill = resolve(vars.get(bg)!, vars);
        expect(contrast(text, fill), `${text} on ${bg} ${fill}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  // Text on solid blue is --on-sel (#130, DS-Dark: white on the lifted dark blue is 3.6:1). No stylesheet paints
  // --ip-accent-hover, so the accent itself is the only solid blue text sits on.
  for (const [theme, vars] of Object.entries(themes)) {
    it(`${theme}: --on-sel keeps AA (4.5:1) on the accent`, () => {
      const text = resolve(vars.get("--on-sel")!, vars);
      for (const bg of ["--sel", "--ip-accent"]) {
        const fill = resolve(vars.get(bg)!, vars);
        expect(contrast(text, fill), `${text} on ${bg} ${fill}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  it("no stylesheet paints the accent hover, so --on-sel has no other solid blue to read on", () => {
    const users = guardedCss({ "tokens.css": "defines it", "theme-force.css": "generated from tokens.css" }).filter((f) =>
      /var\(--ip-accent-hover\)/.test(read(f)),
    );
    expect(users).toEqual([]);
  });

  it("paints gradients only on the logo, the Hand off shimmer and two neutral patterns", () => {
    const found: string[] = [];
    // Every packages/ui/src/*.css (found, not listed) except the three that hold gradients by design.
    for (const file of guardedCss(GRADIENT_NOT_GUARDED)) {
      for (const [sel, body] of rules(read(file))) {
        if (!/gradient\(|--ip-shimmer/.test(body)) continue;
        if (!GRADIENT_ALLOWED.some((re) => re.test(sel))) found.push(`${file}: ${sel}`);
      }
    }
    expect(found, "chrome (top bar, panel headers, canvas, selection) stays flat").toEqual([]);
  });

  it("keeps the Hand off shimmer", () => {
    const motion = rules(read("motion.css"));
    expect(motion.some(([sel, body]) => sel.includes("::after") && /background:\s*var\(--ip-shimmer\)/.test(body))).toBe(true);
  });
});

// Focus ring (#777, #295): two tones, 1 px of paper then 2 px of blue (DS-Components "Focus is the two-tone ring:
// 1 px paper, 2 px blue"). The blue band must reach 3:1 (WCAG 1.4.11) against every ground a focused control can sit
// on, and against the paper band that separates it from the control.
const presentOnly = declarations(blockAfter(css, css.search(/^\.ip-present\s*\{/m)));
const present = new Map([...dark, ...presentOnly]);
// <html data-theme="dark"> (theme-force.css, generated from tokens.css): the light :root with the pinned dark block on top.
const forced = read("theme-force.css");
const pinnedDark = new Map([...light, ...declarations(blockAfter(forced, forced.indexOf(':root[data-theme="dark"]')))]);
const focusThemes = { light, dark, present } as const;

/** `value` with every var() replaced by what it resolves to in `vars`, as the browser computes it on that element. */
function expand(value: string, vars: Map<string, string>, depth = 0): string {
  if (depth > 10) throw new Error(`var() cycle at ${value}`);
  return value.replace(/var\((--[\w-]+)\)/g, (_, name: string) => {
    const next = vars.get(name);
    if (next === undefined) throw new Error(`${name} is not defined`);
    return expand(next, vars, depth + 1);
  });
}

describe("focus ring tokens (#777, #295)", () => {
  it("--focus-ring is exactly DS-Components' ring, and the inset form is 2 px blue then 1 px paper", () => {
    expect(light.get("--focus-ring")).toBe("0 0 0 1px var(--paper), 0 0 0 3px var(--sel)");
    expect(light.get("--focus-ring-inset")).toBe("inset 0 0 0 2px var(--sel), inset 0 0 0 3px var(--paper)");
    // Dark needs no second value: the ring reads the lifted --sel and --paper on the same element.
    expect(darkOnly.has("--focus-ring")).toBe(false);
    expect(darkOnly.has("--focus-ring-inset")).toBe(false);
  });

  it("the Ink names are the inspa ring in every theme", () => {
    for (const vars of [light, dark, pinnedDark, present]) {
      expect(vars.get("--ip-focus-ring")).toBe("var(--focus-ring)");
      expect(vars.get("--ip-focus-ring-inset")).toBe("var(--focus-ring-inset)");
    }
  });

  const resolved = {
    light: ["0 0 0 1px #fafafa, 0 0 0 3px #2f5bff", "inset 0 0 0 2px #2f5bff, inset 0 0 0 3px #fafafa"],
    "OS dark": ["0 0 0 1px #211f1c, 0 0 0 3px #5b7dff", "inset 0 0 0 2px #5b7dff, inset 0 0 0 3px #211f1c"],
    '[data-theme="dark"]': ["0 0 0 1px #211f1c, 0 0 0 3px #5b7dff", "inset 0 0 0 2px #5b7dff, inset 0 0 0 3px #211f1c"],
    present: ["0 0 0 1px #211f1c, 0 0 0 3px #5b7dff", "inset 0 0 0 2px #5b7dff, inset 0 0 0 3px #211f1c"],
  } as const;
  const varsOf = { light, "OS dark": dark, '[data-theme="dark"]': pinnedDark, present } as const;
  for (const [theme, [ring, inset]] of Object.entries(resolved)) {
    it(`${theme}: --ip-focus-ring resolves to 1 px paper, 2 px --sel`, () => {
      const vars = varsOf[theme as keyof typeof varsOf];
      expect(expand("var(--ip-focus-ring)", vars)).toBe(ring);
      expect(expand("var(--ip-focus-ring-inset)", vars)).toBe(inset);
    });
  }

  for (const [theme, vars] of Object.entries(focusThemes)) {
    for (const ground of ["--ip-bg", "--ip-bg-raised", "--ip-canvas", "--ip-focus-inner"]) {
      it(`${theme}: --ip-focus-outer reaches 3:1 against ${ground}`, () => {
        const outer = resolve(vars.get("--ip-focus-outer")!, vars);
        const under = resolve(vars.get(ground)!, vars);
        expect(contrast(outer, under), `${outer} on ${under}`).toBeGreaterThanOrEqual(3);
      });
    }
  }
});

describe("contrast helper", () => {
  it("matches known WCAG ratios", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
    expect(contrast("rgb(255, 255, 255)", "#fff")).toBeCloseTo(1, 5);
  });
});
