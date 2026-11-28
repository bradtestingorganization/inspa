// The inspa tokens (#21): tokens.css defines every design-system token of the master doc (Design system ›
// Foundations: colour, Studio type, space, shape, elevation) with the master doc's values, the motion tokens of
// docs/polish.md, and keeps the Ink names (--ip-*) as aliases of the inspa tokens so component CSS keeps working.
// Parses tokens.css itself: vitest stubs CSS imports (even ?raw) to an empty string.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const raw = readFileSync(join(here, "tokens.css"), "utf8");
const css = raw.replace(/\/\*[\s\S]*?\*\//g, "");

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
const reduce = declarations(blockAfter(css, css.indexOf("@media (prefers-reduced-motion: reduce)")));

/** The master doc's tokens (project/inspa.css of the founder's design canvas), with their values. */
const MASTER: Record<string, string> = {
  "--paper": "#fbfaf6",
  "--raised": "#f4f2ec",
  "--canvas": "#e9e7e0",
  "--white": "#ffffff",
  "--line": "#e0ddd3",
  "--line-strong": "#cfcbbf",
  "--fill": "#f0eee7",
  "--fill-hover": "#e8e5dc",
  "--fill-on": "#dedad0",
  "--ink": "#1c1b18",
  "--ink-2": "#4a4740",
  "--muted": "#67635a",
  "--on-ink": "#fbfaf6",
  "--sel": "#2f5bff",
  "--sel-soft": "rgba(47, 91, 255, 0.11)",
  "--sel-text": "#2448d8",
  "--spark-1": "#7c3aed",
  "--spark-2": "#0891b2",
  "--spark-3": "#db2777",
  "--agent": "#be185d",
  "--live": "#0e9f6e",
  "--ok": "#1e7a4a",
  "--ok-soft": "rgba(30, 122, 74, 0.11)",
  "--warn": "#9a5b00",
  "--warn-soft": "rgba(154, 91, 0, 0.11)",
  "--danger": "#b42318",
  "--danger-soft": "rgba(180, 35, 24, 0.1)",
  "--note": "#c2410c",
  "--note-soft": "rgba(194, 65, 12, 0.1)",
  "--component": "#6d28d9",
  "--r-1": "3px",
  "--r-2": "5px",
  "--r-3": "8px",
  "--r-4": "12px",
  "--r-pill": "999px",
  "--sh-1": "0 1px 2px rgba(28, 27, 24, 0.08)",
  "--sh-2": "0 0 0 1px rgba(28, 27, 24, 0.07), 0 8px 24px rgba(28, 27, 24, 0.1)",
  "--sh-3": "0 0 0 1px rgba(28, 27, 24, 0.07), 0 24px 64px rgba(28, 27, 24, 0.18)",
};

/** Studio type (Foundations › Type): size / line height per step. */
const TYPE: Record<string, [string, string]> = {
  display: ["60px", "64px"],
  title: ["26px", "32px"],
  heading: ["17px", "23px"],
  body: ["14px", "21px"],
  ui: ["13px", "18px"],
  small: ["12px", "17px"],
  label: ["11px", "14px"],
  code: ["12px", "18px"],
};

/** docs/polish.md › Motion tokens. */
const MOTION: Record<string, string> = {
  "--dur-instant": "0ms",
  "--dur-1": "80ms",
  "--dur-2": "140ms",
  "--dur-3": "220ms",
  "--dur-4": "320ms",
  "--dur-settle": "600ms",
  "--ease-out": "cubic-bezier(0.2, 0.8, 0.2, 1)",
  "--ease-in-out": "cubic-bezier(0.65, 0, 0.35, 1)",
  "--ease-exit": "cubic-bezier(0.4, 0, 1, 1)",
};

/** Ink name -> the inspa token it now aliases. */
const ALIASES: Record<string, string> = {
  "--ip-bg": "--paper",
  "--ip-bg-raised": "--raised",
  "--ip-canvas": "--canvas",
  "--ip-fill": "--fill",
  "--ip-fill-hover": "--fill-hover",
  "--ip-fill-pressed": "--fill-on",
  "--ip-raise": "--paper",
  "--ip-border": "--line",
  "--ip-border-strong": "--line-strong",
  "--ip-text": "--ink",
  "--ip-text-2": "--ink-2",
  "--ip-muted": "--muted",
  "--ip-primary": "--ink",
  "--ip-on-primary": "--on-ink",
  "--ip-selected": "--sel-soft",
  "--ip-accent": "--sel",
  "--ip-accent-text": "--sel-text",
  "--ip-accent-soft": "--sel-soft",
  "--ip-agent": "--agent",
  "--ip-spark-1": "--spark-1",
  "--ip-spark-2": "--spark-2",
  "--ip-spark-3": "--spark-3",
  "--ip-ok": "--ok",
  "--ip-ok-soft": "--ok-soft",
  "--ip-warn": "--warn",
  "--ip-warn-soft": "--warn-soft",
  "--ip-danger": "--danger",
  "--ip-danger-soft": "--danger-soft",
  "--ip-inverse-bg": "--ink",
  "--ip-inverse-text": "--on-ink",
  "--ip-note": "--note",
  "--ip-component": "--component",
  "--ip-font": "--sans",
  "--ip-mono": "--mono",
  "--ip-radius-sm": "--r-1",
  "--ip-radius-md": "--r-2",
  "--ip-radius-lg": "--r-3",
  "--ip-radius-xl": "--r-4",
  "--ip-radius-full": "--r-pill",
  "--ip-shadow-sm": "--sh-1",
  "--ip-shadow-md": "--sh-2",
  "--ip-shadow-lg": "--sh-3",
  "--dur-fast": "--dur-2",
  "--dur-base": "--dur-3",
  "--ease": "--ease-out",
  "--ease-standard": "--ease-out",
  "--ease-emphasized": "--ease-out",
  "--ease-spring": "--ease-out",
};

describe("inspa design-system tokens (#21)", () => {
  it("defines every master-doc colour, shape and elevation token with the master doc's value", () => {
    for (const [name, value] of Object.entries(MASTER)) expect(light.get(name), name).toBe(value);
  });

  it("defines the Studio faces, weights and type scale", () => {
    expect(light.get("--sans")).toMatch(/^"Instrument Sans",/);
    expect(light.get("--serif")).toMatch(/^"Instrument Serif",/);
    expect(light.get("--mono")).toMatch(/^"IBM Plex Mono",/);
    for (const [w, n] of [["regular", "400"], ["medium", "500"], ["semibold", "600"], ["bold", "700"]]) expect(light.get(`--fw-${w}`)).toBe(n);
    for (const [step, [size, lh]] of Object.entries(TYPE)) {
      expect(light.get(`--fs-${step}`), `--fs-${step}`).toBe(size);
      expect(light.get(`--lh-${step}`), `--lh-${step}`).toBe(lh);
    }
    expect(light.get("--tracking-display")).toBe("-0.025em");
    expect(light.get("--tracking-title")).toBe("-0.02em");
  });

  it("defines the 4 px space grid and the Studio sizes", () => {
    for (const n of [4, 8, 12, 16, 24, 32, 48, 64]) expect(light.get(`--space-${n}`)).toBe(`${n}px`);
    const sizes = { "--control": "30px", "--control-sm": "24px", "--control-lg": "38px", "--row": "28px", "--bar": "44px", "--pad-panel": "14px", "--pad-popover": "4px" };
    for (const [name, value] of Object.entries(sizes)) expect(light.get(name), name).toBe(value);
  });

  it("defines the polish motion tokens, and reduced motion zeroes every duration", () => {
    for (const [name, value] of Object.entries(MOTION)) expect(light.get(name), name).toBe(value);
    for (const name of Object.keys(MOTION).filter((n) => n.startsWith("--dur-"))) {
      expect(reduce.get(name) ?? light.get(name), `${name} under reduce`).toBe("0ms");
    }
  });

  it("names the Motion springs next to the CSS motion tokens", () => {
    const motion = raw.slice(raw.indexOf("2. Motion"), raw.indexOf("--dur-instant"));
    expect(motion).toMatch(/camera \{ stiffness: 260, damping: 32 \}/);
    expect(motion).toMatch(/cursor \{ stiffness: 500, damping: 40 \}/);
    expect(motion).toMatch(/pick \{ stiffness: 320, damping: 30 \}/);
  });

  it("keeps the Ink names as aliases of the inspa tokens", () => {
    for (const [ink, inspa] of Object.entries(ALIASES)) expect(light.get(ink), ink).toBe(`var(${inspa})`);
  });

  it("aliases only point at tokens that exist", () => {
    for (const [name, value] of light) {
      for (const [, ref] of value.matchAll(/var\((--[\w-]+)\)/g)) expect(light.has(ref!), `${name}: ${value}`).toBe(true);
    }
  });

  it("aliases never move layout: Ink sizes that differ from Studio's stay literal", () => {
    for (const name of ["--ip-fs-lg", "--ip-control-md", "--ip-control-lg", "--ip-bar", "--ip-panel-pad-x", "--ip-row", "--ip-space-8"]) {
      expect(light.get(name), name).toMatch(/^\d+px$/);
    }
  });

  it("gives every themed colour token a dark value", () => {
    const themed = ["--paper", "--raised", "--canvas", "--line", "--line-strong", "--fill", "--fill-hover", "--fill-on", "--ink", "--ink-2", "--muted", "--on-ink", "--sel", "--sel-soft", "--sel-text", "--spark-1", "--spark-2", "--spark-3", "--agent", "--ok", "--warn", "--danger", "--component", "--sh-1", "--sh-2", "--sh-3"];
    for (const name of themed) {
      expect(darkOnly.has(name), `${name} in the dark block`).toBe(true);
      expect(darkOnly.get(name), name).not.toBe(light.get(name));
    }
    // The Ink names follow on their own: the dark block does not re-point them at the old scale.
    for (const ink of ["--ip-bg", "--ip-text", "--ip-border", "--ip-accent"]) expect(darkOnly.has(ink), ink).toBe(false);
  });

  it("loads the Studio fonts from @inspa/kit before any rule", () => {
    const imports = [...raw.matchAll(/@import\s+"([^"]+)";/g)].map((m) => m[1]);
    expect(imports[0]).toBe("@inspa/kit/fonts.css");
    expect(raw).not.toMatch(/@fontsource-variable\/geist(-mono)?\//);
    expect(raw.indexOf("@import")).toBeLessThan(raw.search(/^:root\s*\{/m));
    const require = createRequire(import.meta.url);
    expect(readFileSync(require.resolve("@inspa/kit/fonts.css"), "utf8")).toContain("@fontsource/instrument-sans/");
  });
});
