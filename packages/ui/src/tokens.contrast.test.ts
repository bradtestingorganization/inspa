// The 12-step colour scales (#897): text steps must read on the grounds, in light and dark, and the Ink names must
// alias the inspa tokens (#21) or sit on steps. Parses tokens.css itself, so a low-contrast step fails here before any
// component uses it.
// (The Y2K accent checks live in tokens.accents.test.ts, #908.)
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Read from disk: vitest stubs CSS imports (even ?raw) to an empty string. Not `new URL(...)`: in jsdom that is
// jsdom's URL class, which node's fileURLToPath rejects.
const tokensPath = join(dirname(fileURLToPath(import.meta.url)), "tokens.css");
const css = readFileSync(tokensPath, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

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

const light = declarations(blockAfter(css, css.search(/^:root\s*\{/m)));
const darkMedia = blockAfter(css, css.indexOf("@media (prefers-color-scheme: dark)"));
const darkOnly = declarations(blockAfter(darkMedia, darkMedia.indexOf(":root")));
const dark = new Map([...light, ...darkOnly]);
const themes = { light, dark } as const;
const presentAt = css.search(/^\.ip-present\s*\{/m);
const present = declarations(blockAfter(css, presentAt));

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

// The 12-step scales (#897, Radix Colors method): 1–2 grounds, 3–5 component rest/hover/pressed, 6–8 borders,
// 9–10 solids, 11–12 text. Text steps must read on the grounds, and the semantic tokens must sit on steps.
const SCALES = ["gray", "accent"] as const;
const STEPS = Array.from({ length: 12 }, (_, i) => i + 1);

/** Ink name -> the inspa token it aliases (#21), or the scale step it still sits on (#897). Same in both themes. */
const SEMANTIC: Record<string, string> = {
  "--ip-bg": "--paper",
  "--ip-bg-raised": "--raised",
  "--ip-fill": "--fill",
  "--ip-fill-hover": "--fill-hover",
  "--ip-fill-pressed": "--fill-on",
  "--ip-primary": "--ink",
  "--ip-on-primary": "--on-ink",
  "--ip-border": "--line",
  "--ip-border-strong": "--line-strong",
  "--ip-text": "--ink",
  "--ip-text-2": "--ink-2",
  "--ip-muted": "--muted",
  "--ip-hover": "--ip-gray-a3",
  "--ip-selected": "--sel-soft",
  "--ip-accent": "--sel",
  "--ip-accent-hover": "--ip-accent-10",
  "--ip-accent-text": "--sel-text",
  "--ip-inverse-bg": "--ink",
  "--ip-inverse-text": "--on-ink",
};

describe("12-step colour scales (#897)", () => {
  it("defines --ip-gray-1..12 and --ip-accent-1..12 as opaque colours in light and overrides them for dark", () => {
    for (const scale of SCALES) {
      for (const n of STEPS) {
        const name = `--ip-${scale}-${n}`;
        expect(light.has(name), `${name} in :root`).toBe(true);
        expect(darkOnly.has(name), `${name} in the dark block`).toBe(true);
        expect(() => rgb(light.get(name)!), name).not.toThrow();
        expect(() => rgb(darkOnly.get(name)!), name).not.toThrow();
      }
    }
  });

  it("each scale steps monotonically: darker towards 12 in light, lighter towards 12 in dark", () => {
    for (const scale of SCALES) {
      const lum = (vars: Map<string, string>) => STEPS.map((n) => luminance(vars.get(`--ip-${scale}-${n}`)!));
      const l = lum(light);
      const d = lum(dark);
      // 9 and 10 are the solid fill and its hover, which the method lets break the ramp; check 1–8 and 11–12.
      for (const i of [1, 2, 3, 4, 5, 6, 7, 11]) {
        expect(l[i]!, `light ${scale}-${i + 1}`).toBeLessThan(l[i - 1]!);
        expect(d[i]!, `dark ${scale}-${i + 1}`).toBeGreaterThan(d[i - 1]!);
      }
    }
  });

  for (const [theme, vars] of Object.entries(themes)) {
    for (const scale of SCALES) {
      for (const ground of [1, 2]) {
        it(`${theme}: ${scale}-11 on ${scale}-${ground} is AA (4.5:1) and ${scale}-12 is AAA (7:1)`, () => {
          const bg = vars.get(`--ip-${scale}-${ground}`)!;
          expect(contrast(vars.get(`--ip-${scale}-11`)!, bg)).toBeGreaterThanOrEqual(4.5);
          expect(contrast(vars.get(`--ip-${scale}-12`)!, bg)).toBeGreaterThanOrEqual(7);
        });
      }
    }

    it(`${theme}: text tokens keep AA on every ground (bg, bg-raised, canvas)`, () => {
      for (const fg of ["--ip-text", "--ip-text-2", "--ip-muted", "--ip-accent-text"]) {
        for (const bg of ["--ip-bg", "--ip-bg-raised", "--ip-canvas", "--ip-fill"]) {
          const ratio = contrast(resolve(vars.get(fg)!, vars), resolve(vars.get(bg)!, vars));
          expect(ratio, `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      const onAccent = contrast(resolve(vars.get("--ip-on-accent")!, vars), resolve(vars.get("--ip-accent")!, vars));
      expect(onAccent, "--ip-on-accent on --ip-accent").toBeGreaterThanOrEqual(4.5);
    });
  }

  it("the Ink names alias their inspa token (or a scale step) in both themes (#21)", () => {
    for (const [token, target] of Object.entries(SEMANTIC)) {
      expect(light.get(token), `${token} in :root`).toBe(`var(${target})`);
      expect(dark.get(token), `${token} in dark`).toBe(`var(${target})`);
    }
  });

  it("the accent wash is --sel-soft in light and keeps Ink's lighter dark step (#21; the master doc has no dark theme)", () => {
    expect(light.get("--ip-accent-soft")).toBe("var(--sel-soft)");
    expect(dark.get("--ip-accent-soft")).toBe("var(--ip-accent-a3)");
    expect(dark.get("--ip-accent-a3")).toBe("rgba(91, 127, 255, 0.16)");
  });

  it("the canvas is darker than the panels in light and in dark (Ink, #1324; inspa --canvas, #21)", () => {
    expect(light.get("--ip-canvas")).toBe("var(--canvas)");
    for (const vars of [light, dark]) {
      expect(luminance(resolve("var(--canvas)", vars))).toBeLessThan(luminance(resolve("var(--paper)", vars)));
    }
    expect(dark.get("--canvas")).toBe("#0e0e0e");
    expect(present.get("--canvas")).toBe("#0e0e0e");
  });

  it("the neutral scale has no hue (Ink, #1324): R = G = B on every gray step", () => {
    for (const vars of [light, dark]) {
      for (const n of STEPS) expect(vars.get(`--ip-gray-${n}`), `--ip-gray-${n}`).toMatch(/^#([0-9a-f]{2})\1\1$/);
    }
  });

  it("present mode (always dark) uses the dark gray scale", () => {
    for (const n of STEPS) {
      const name = `--ip-gray-${n}`;
      expect(present.get(name), `${name} in .ip-present`).toBe(darkOnly.get(name));
    }
    for (const token of ["--ip-bg", "--ip-bg-raised", "--ip-border", "--ip-text", "--ip-text-2", "--ip-muted", "--ip-hover"]) {
      expect(present.get(token), `${token} in .ip-present`).toBe(`var(${SEMANTIC[token]})`);
    }
    // The inspa grounds and ink those names read are re-declared with their dark values (#21).
    for (const name of ["--paper", "--raised", "--canvas", "--fill", "--fill-hover", "--fill-on", "--line", "--line-strong", "--ink", "--ink-2", "--muted", "--on-ink"]) {
      expect(present.get(name), `${name} in .ip-present`).toBe(darkOnly.get(name));
    }
  });
});

describe("contrast helper", () => {
  it("matches known WCAG ratios", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
    expect(contrast("rgb(255, 255, 255)", "#fff")).toBeCloseTo(1, 5);
  });
});
