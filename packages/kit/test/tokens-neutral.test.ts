// Neutral light (#463, master doc › Canvas screens › E14 System › SY-4 "Three themes"): @inspa/kit/tokens-neutral.css
// is the light theme with its grounds, fills and lines re-mixed to greys. It must hold every token that differs
// between themes (the tokens.css dark block, key for key, so it holds on a dark OS and under `.e-dark`), keep ink,
// signals and shadows at their light values, take E14's drawn greys, keep every text pair at DS-Dark's 5:1 on paper,
// raised and fill, and never touch --white (the user's app is never recoloured). Parses the stylesheets: vitest stubs
// CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { colour, contrast, dark, decl, eDark, eNeutral, kit, light, over, read, rules } from "./css";

const norm = (v: string) =>
  v
    .trim()
    .replace(/\s*,\s*/g, ", ")
    .replace(/\s+/g, " ")
    .toLowerCase();
function props(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1]!, norm(m[2]!));
  return out;
}

const css = read("tokens-neutral.css");
const top = rules(css);
const neutral = props(eNeutral);
const lightProps = props(light);
const darkProps = props(dark);

/** Grounds and lines (the code well's too): the only tokens Neutral light changes. */
const GROUNDS = ["--paper", "--raised", "--canvas", "--line", "--line-strong", "--fill", "--fill-hover", "--fill-on", "--code-bg", "--code-line"];
/** :root aliases that read a ground, declared again so they resolve against the neutral one. */
const ALIASES = ["--focus-ring", "--focus-ring-inset"];
/** E14 SY-4 draws Neutral light's canvas and islands with these. */
const E14 = { "--canvas": "#e6e6e4", "--paper": "#fafafa" };
/** The warm light values the greys were mixed from (#463); the brand's, no longer in the editor (#596). */
const WARM: Record<string, string> = {
  "--paper": "#fbfaf6",
  "--raised": "#f4f2ec",
  "--line": "#e0ddd3",
  "--line-strong": "#cfcbbf",
  "--fill": "#f0eee7",
  "--fill-hover": "#e8e5dc",
  "--fill-on": "#dedad0",
  "--code-bg": "#1c1b18",
  "--code-line": "#1c1b18",
};

const hex = (v: string) => {
  const m = /^#([0-9a-f]{6})$/i.exec(v);
  if (!m) throw new Error(`not a 6-digit hex: ${v}`);
  return [0, 2, 4].map((i) => parseInt(m[1]!.slice(i, i + 2), 16)) as [number, number, number];
};
/** OKLCH lightness of an sRGB hex (Björn Ottosson's OKLab). */
function oklchL(v: string): number {
  const [r, g, b] = hex(v).map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
}

describe("@inspa/kit Neutral light, tokens-neutral.css (#463)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./tokens-neutral.css"]).toBe("./tokens-neutral.css");
    expect(pkg.files).toContain("tokens-neutral.css");
  });

  it("is one rule, for one subtree only: the window's light theme is :root itself since #596 (no data-canvas)", () => {
    expect([...top.keys()]).toEqual([".e-neutral"]);
  });

  it("is an alias of :root's light set (#596): every token it declares has its light :root value", () => {
    for (const [k, v] of neutral) {
      if (ALIASES.includes(k)) continue;
      expect(v, k).toBe(lightProps.get(k));
    }
  });

  it("declares every token the dark block changes, key for key, plus the re-resolved aliases: nothing else inherits by accident", () => {
    expect(darkProps.size).toBeGreaterThan(30);
    expect([...neutral.keys()].sort()).toEqual([...darkProps.keys(), ...ALIASES].sort());
    // Everything left out is the same in every theme: type, space, shape, motion, --white, the canvas kit's colours.
    const inherited = [...lightProps.keys()].filter((k) => !neutral.has(k));
    expect(inherited).toContain("--white");
    for (const k of inherited) expect(darkProps.has(k), `${k} differs in dark, so neutral must set it`).toBe(false);
  });

  it("keeps ink, signals and shadows at their warm light values, so each signal means the same in Warm and Neutral", () => {
    for (const [k, v] of neutral) {
      if (GROUNDS.includes(k)) continue;
      expect(v, k).toBe(lightProps.get(k));
    }
    // --float is the dark block's var(--raised); in neutral it is light's var(--paper), the neutral paper.
    expect(neutral.get("--float")).toBe("var(--paper)");
  });

  it("takes E14's canvas and islands as drawn, in :root too; every other ground is the grey of its old warm value's lightness", () => {
    for (const [k, v] of Object.entries(E14)) {
      expect(neutral.get(k), k).toBe(v);
      expect(lightProps.get(k), `:root ${k}`).toBe(v);
    }
    for (const k of GROUNDS) {
      const v = neutral.get(k)!;
      expect(v, k).toBe(lightProps.get(k));
      if (k === "--canvas") continue; // E14's #e6e6e4 is a hair warm (B 2 under R and G): the doc wins
      const [r, g, b] = hex(v);
      expect([r, g], `${k} is a true grey`).toEqual([b, b]);
      expect(Math.abs(oklchL(v) - oklchL(WARM[k]!)), k).toBeLessThanOrEqual(0.005);
    }
  });

  it("keeps the light theme's order of grounds: canvas darkest, paper lightest, fills step down", () => {
    const L = (k: string) => oklchL(neutral.get(k)!);
    expect(L("--paper")).toBeGreaterThan(L("--raised"));
    expect(L("--raised")).toBeGreaterThan(L("--fill"));
    expect(L("--fill")).toBeGreaterThan(L("--fill-hover"));
    expect(L("--fill-hover")).toBeGreaterThan(L("--fill-on"));
    expect(L("--paper")).toBeGreaterThan(L("--canvas"));
    expect(L("--line")).toBeGreaterThan(L("--line-strong"));
  });

  // DS-Dark: "Text pairs checked on paper, raised and fill: all at least 5:1". Plain text holds that in every theme.
  // A signal word on its own soft fill is held to AA (4.5:1), as tokens.text.test.ts does for the badges: Warm light
  // itself has --danger on --danger-soft over --fill at 4.83 (ink and signals are not this ticket's to change), and
  // Neutral light may not fall below Warm light anywhere.
  const THEMES = { "warm light": light, dark: eDark, "neutral light": eNeutral };
  const TEXT = ["--ink", "--ink-2", "--muted", "--sel-text", "--danger", "--agent", "--component", "--live-text"];
  const SIGNAL_TEXT: [string, string][] = [
    ["--ok-text", "--ok-soft"],
    ["--warn-text", "--warn-soft"],
    ["--note-text", "--note-soft"],
    ["--sel-text", "--sel-soft"],
    ["--danger", "--danger-soft"],
  ];
  /** Every text pair in a theme, as [label, ratio, floor]. */
  function pairs(theme: string): [string, number, number][] {
    const out: [string, number, number][] = [];
    for (const g of ["--paper", "--raised", "--fill"]) {
      const ground = colour(theme, g);
      for (const t of TEXT) out.push([`${t} on ${g}`, contrast(colour(theme, t), ground), 5]);
      for (const [t, soft] of SIGNAL_TEXT) out.push([`${t} on ${soft} over ${g}`, contrast(colour(theme, t), over(colour(theme, soft), ground)), 4.5]);
    }
    for (const [t, g] of [
      ["--on-sel", "--sel"],
      ["--on-note", "--note"],
      ["--on-ink", "--ink"],
    ] as const) {
      out.push([`${t} on ${g}`, contrast(colour(theme, t), colour(theme, g)), 4.5]);
    }
    return out;
  }

  it("text reaches 5:1 on paper, raised and fill, and signal words AA on their soft fills, in all three themes", () => {
    const low: string[] = [];
    for (const [name, theme] of Object.entries(THEMES)) {
      for (const [label, r, floor] of pairs(theme)) if (r < floor) low.push(`${name}: ${label} ${r.toFixed(2)} < ${floor}`);
    }
    expect(low).toEqual([]);
  });

  it("no text pair is lower in Neutral light than in Warm light (within 0.05)", () => {
    const warm = new Map(pairs(light).map(([label, r]) => [label, r]));
    const worse = pairs(eNeutral)
      .filter(([label, r]) => r < warm.get(label)! - 0.05)
      .map(([label, r]) => `${label} ${r.toFixed(2)}`);
    expect(worse).toEqual([]);
  });

  it("keeps every text pair at its Warm light contrast, within 0.1", () => {
    for (const g of ["--paper", "--raised", "--fill", "--fill-hover", "--fill-on"]) {
      for (const t of ["--ink", "--ink-2", "--muted"]) {
        const warm = contrast(colour(light, t), colour(light, g));
        const grey = contrast(colour(eNeutral, t), colour(eNeutral, g));
        expect(Math.abs(warm - grey), `${t} on ${g}`).toBeLessThanOrEqual(0.1);
      }
    }
  });

  it("leaves --white alone: the user's app is never recoloured", () => {
    expect(neutral.has("--white")).toBe(false);
  });

  it("sets the light colour scheme and the text colour, and no background (the surface under it decides)", () => {
    expect(decl(eNeutral, "color-scheme")).toBe("light");
    expect(decl(eNeutral, "color")).toBe("var(--ink)");
    expect(decl(eNeutral, "background")).toBeUndefined();
    expect(decl(eNeutral, "background-color")).toBeUndefined();
  });

  it("moves nothing", () => {
    expect(css).not.toMatch(/transition|animation|@keyframes/);
  });
});
