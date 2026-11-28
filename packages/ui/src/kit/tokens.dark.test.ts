// The dark theme is the master doc's (#130): Design system › Dark theme (DS-Dark, "Same rules, lights down"), the same
// token names with every value re-mixed. Parses tokens.css itself (vitest stubs CSS imports, even ?raw), so a value
// that drifts from DS-Dark, or a text pair that drops under DS-Dark's 5:1, fails here.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Not `new URL(...)`: in jsdom that is jsdom's URL class, which node's fileURLToPath rejects.
const raw = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "tokens.css"), "utf8");
const css = raw.replace(/\/\*[\s\S]*?\*\//g, "");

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
const present = declarations(blockAfter(css, css.search(/^\.ip-present\s*\{/m)));

/** DS-Dark's tokens table and tokens.css block, value for value. */
const DS_DARK: Record<string, string> = {
  "--paper": "#211f1c",
  "--raised": "#292724",
  "--canvas": "#141311",
  "--fill": "#2d2b27",
  "--fill-hover": "#35332f",
  "--fill-on": "#403d37",
  "--line": "#36342f",
  "--line-strong": "#4a4740",
  "--ink": "#f2f0ea",
  "--ink-2": "#cdc9be",
  "--muted": "#a29d90",
  "--on-ink": "#1c1b18",
  "--sel": "#5b7dff",
  "--sel-text": "#93a8ff",
  "--sel-soft": "rgba(91, 125, 255, 0.18)",
  "--on-sel": "#0c1238",
  "--spark-1": "#a78bfa",
  "--spark-2": "#22d3ee",
  "--spark-3": "#f472b6",
  "--agent": "#f472b6",
  "--live": "#34d399",
  "--note": "#fb923c",
  "--on-note": "#1c1b18",
  "--ok": "#5fcf8f",
  "--warn": "#e8a93f",
  "--danger": "#ff8a80",
  "--component": "#b69cff",
};

/** "Soft fills: the same colour at 14%". */
const SOFT: Record<string, string> = { "--ok-soft": "--ok", "--warn-soft": "--warn", "--danger-soft": "--danger", "--note-soft": "--note" };

/** The grounds and ink Present mode (always dark) re-declares. */
const GROUNDS_AND_INK = ["--paper", "--raised", "--canvas", "--fill", "--fill-hover", "--fill-on", "--line", "--line-strong", "--ink", "--ink-2", "--muted", "--on-ink"];

function rgb(colour: string): [number, number, number] {
  const hex = /^#([0-9a-f]{6})$/i.exec(colour);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1]!.slice(i, i + 2), 16)) as [number, number, number];
  const fn = /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/.exec(colour);
  if (fn) return [Number(fn[1]), Number(fn[2]), Number(fn[3])];
  throw new Error(`unsupported colour ${colour}`);
}

const alpha = (colour: string) => Number(/^rgba\([^)]*,\s*([\d.]+)\s*\)$/.exec(colour)?.[1] ?? NaN);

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

describe("dark theme tokens are DS-Dark's (#130)", () => {
  it.each(Object.entries(DS_DARK))("%s is %s in dark", (name, value) => {
    expect(darkOnly.get(name), `${name} in the dark block`).toBe(value);
  });

  it.each(Object.entries(SOFT))("%s is %s at 14% in dark", (soft, solid) => {
    const value = darkOnly.get(soft)!;
    expect(rgb(value)).toEqual(rgb(darkOnly.get(solid)!));
    expect(alpha(value)).toBe(0.14);
  });

  it("--white stays #ffffff in both themes (only behind app frames)", () => {
    expect(light.get("--white")).toBe("#ffffff");
    expect(darkOnly.has("--white")).toBe(false);
  });

  it("--on-sel is text on solid blue: #ffffff light, #0c1238 dark, at least 4.5:1 on --sel in both", () => {
    expect(light.get("--on-sel")).toBe("#ffffff");
    expect(dark.get("--on-sel")).toBe("#0c1238");
    for (const vars of [light, dark]) expect(contrast(vars.get("--on-sel")!, vars.get("--sel")!)).toBeGreaterThanOrEqual(4.5);
    // Why it exists: white on the lifted blue is 3.6:1.
    expect(contrast("#ffffff", dark.get("--sel")!)).toBeLessThan(4.5);
  });

  it("--on-note is text on solid note orange: #ffffff light, #1c1b18 dark, at least 4.5:1 on --note in both (#201)", () => {
    expect(light.get("--on-note")).toBe("#ffffff");
    expect(dark.get("--on-note")).toBe("#1c1b18");
    for (const [theme, vars] of Object.entries({ light, dark })) {
      expect(contrast(vars.get("--on-note")!, vars.get("--note")!), `${theme} --on-note on --note`).toBeGreaterThanOrEqual(4.5);
    }
    // Why it exists: white on the lifted orange is 2.3:1.
    expect(contrast("#ffffff", dark.get("--note")!)).toBeCloseTo(2.3, 1);
  });

  it("text and icons on the editor's solid --note fills take --on-note (pins, badges; #201)", () => {
    const ui = join(dirname(fileURLToPath(import.meta.url)), "..");
    const rules = [
      [join(ui, "notes.css"), ".ip-dnote-marker"],
      [join(ui, "viewmore.css"), '.ip-note-tool[aria-pressed="true"]'],
    ] as const;
    for (const [file, sel] of rules) {
      const src = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      const body = [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1]!.trim() === sel)?.[2] ?? "";
      expect(body, `${sel} paints solid --note`).toMatch(/background:\s*var\(--(ip-)?note\)/);
      expect(body, `${sel} text`).toMatch(/(^|;)\s*color:\s*var\(--on-note\)/);
    }
  });

  for (const [theme, vars] of Object.entries({ light, dark })) {
    it(`${theme}: --ink, --ink-2 and --muted are at least 5:1 on --paper, --raised and --fill`, () => {
      for (const fg of ["--ink", "--ink-2", "--muted"]) {
        for (const bg of ["--paper", "--raised", "--fill"]) {
          const ratio = contrast(vars.get(fg)!, vars.get(bg)!);
          expect(ratio, `${theme} ${fg} on ${bg}`).toBeGreaterThanOrEqual(5);
        }
      }
    });
  }

  it("grounds are warm charcoal, not neutral grey: red above blue on every dark ground", () => {
    for (const name of ["--paper", "--raised", "--canvas", "--fill", "--fill-hover", "--fill-on", "--line", "--line-strong"]) {
      const [r, , b] = rgb(darkOnly.get(name)!);
      expect(r, name).toBeGreaterThan(b);
    }
  });

  it("lighter is closer: canvas darkest, then paper, then raised", () => {
    const l = (n: string) => luminance(dark.get(n)!);
    expect(l("--canvas")).toBeLessThan(l("--paper"));
    expect(l("--paper")).toBeLessThan(l("--raised"));
  });

  it("Present mode (always dark) re-declares DS-Dark's grounds and ink", () => {
    for (const name of GROUNDS_AND_INK) expect(present.get(name), `${name} in .ip-present`).toBe(DS_DARK[name]);
  });

  it("no comment says the master doc has no dark theme", () => {
    expect(raw).not.toMatch(/no dark theme/i);
  });
});
