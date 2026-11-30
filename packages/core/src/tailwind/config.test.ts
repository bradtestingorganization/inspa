import { describe, expect, it } from "vitest";
import { tailwindClassToken } from "../edit/check-pass.js";
import { tailwindConfigTheme } from "./config.js";
import { tailwindTokens, themeDeclarations, themeFrom } from "./theme.js";

const hex = (h: string) => `#${h}`;

describe("tailwindConfigTheme (a v3 config, parsed, never run)", () => {
  it("reads theme.extend: nested colours with DEFAULT, spacing, radius, a fontSize tuple, weights, families", () => {
    const src = `/** @type {import('tailwindcss').Config} */
export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        brand: { DEFAULT: "${hex("ff3366")}", 500: "${hex("e11d48")}", light: { 100: "${hex("ffe4e6")}" } },
        surface: "hsl(var(--surface))",
      },
      spacing: { gutter: "20px", "13": "3.25rem", 0.5: "2px" },
      borderRadius: { card: "10px" },
      fontSize: { hero: ["3rem", { lineHeight: "1" }] },
      fontWeight: { heavy: 850 },
      lineHeight: { snugger: "1.2" },
      letterSpacing: { loose: "0.08em" },
      fontFamily: { display: ["Inter", "sans-serif"] },
    },
  },
};
`;
    expect(tailwindConfigTheme(src)).toEqual([
      { name: "--color-brand", value: hex("ff3366") },
      { name: "--color-brand-500", value: hex("e11d48") },
      { name: "--color-brand-light-100", value: hex("ffe4e6") },
      { name: "--color-surface", value: "hsl(var(--surface))" },
      { name: "--spacing-gutter", value: "20px" },
      { name: "--spacing-13", value: "3.25rem" },
      { name: "--spacing-0_5", value: "2px" },
      { name: "--radius-card", value: "10px" },
      { name: "--text-hero", value: "3rem" },
      { name: "--font-weight-heavy", value: "850" },
      { name: "--leading-snugger", value: "1.2" },
      { name: "--tracking-loose", value: "0.08em" },
      { name: "--font-display", value: "Inter, sans-serif" },
    ]);
  });

  it("a namespace under theme (not extend) replaces Tailwind's defaults; extend still adds", () => {
    const src = `module.exports = {
  theme: {
    colors: { ink: "${hex("111111")}", paper: "${hex("ffffff")}" },
    extend: { colors: { brand: "${hex("ff3366")}" } },
  },
};`;
    const vars = tailwindConfigTheme(src, "tailwind.config.cjs");
    expect(vars[0]).toEqual({ name: "--color-*", value: "initial" });
    const theme = themeFrom([{ name: "--color-red-500", value: hex("ef4444") }, ...vars], 3);
    expect(theme.colors).toEqual({ ink: hex("111111"), paper: hex("ffffff"), brand: hex("ff3366") });
  });

  it("reads a TypeScript config with satisfies, a named const and defineConfig-style wrappers", () => {
    const ts = `import type { Config } from "tailwindcss";
const config = {
  content: [],
  theme: { extend: { colors: { brand: "${hex("ff3366")}" } } },
} satisfies Config;
export default config;`;
    expect(tailwindConfigTheme(ts, "tailwind.config.ts")).toEqual([{ name: "--color-brand", value: hex("ff3366") }]);
    const wrapped = `export default defineConfig({ theme: { extend: { borderRadius: { pill: "999px" } } } } as Config);`;
    expect(tailwindConfigTheme(wrapped, "tailwind.config.mts")).toEqual([{ name: "--radius-pill", value: "999px" }]);
  });

  it("leaves out what it would have to run: references, require, functions, spreads, theme()", () => {
    const src = `const colors = require("tailwindcss/colors");
const defaultTheme = require("tailwindcss/defaultTheme");
module.exports = {
  theme: {
    extend: {
      colors: { primary: colors.blue, accent: ({ opacityValue }) => "x", ring: "theme('colors.blue.500')", ok: "${hex("00aa55")}", ...colors },
      fontFamily: { sans: ["Inter", ...defaultTheme.fontFamily.sans] },
      spacing: ({ theme }) => ({ big: "99px" }),
    },
  },
};`;
    expect(tailwindConfigTheme(src)).toEqual([
      { name: "--color-ok", value: hex("00aa55") },
      { name: "--font-sans", value: "Inter" },
    ]);
  });

  it("is empty for no theme, or a file that is not a config", () => {
    expect(tailwindConfigTheme("export default { content: [] };")).toEqual([]);
    expect(tailwindConfigTheme("this is { not :: javascript")).toEqual([]);
    expect(tailwindConfigTheme("")).toEqual([]);
  });

  it("gives the class names a v3 project writes (bg-brand, bg-brand-500, p-gutter, rounded-card) their theme token", () => {
    const src = `export default { theme: { extend: {
      colors: { brand: { DEFAULT: "${hex("ff3366")}", 500: "${hex("e11d48")}" } },
      spacing: { gutter: "20px" },
      borderRadius: { card: "10px" },
    } } };`;
    const defaults = themeDeclarations(`@theme { --color-red-500: ${hex("ef4444")}; --radius-md: 0.375rem; --spacing: 0.25rem; }`);
    const names = new Set(tailwindTokens(themeFrom([...defaults, ...tailwindConfigTheme(src)], 3)).map((t) => t.name));
    expect(tailwindClassToken("bg-brand", names)).toBe("--color-brand");
    expect(tailwindClassToken("hover:bg-brand-500/50", names)).toBe("--color-brand-500");
    expect(tailwindClassToken("p-gutter", names)).toBe("--spacing-gutter");
    expect(tailwindClassToken("rounded-card", names)).toBe("--radius-card");
    expect(tailwindClassToken("bg-red-500", names)).toBe("--color-red-500");
    expect(tailwindClassToken("bg-nope", names)).toBeUndefined();
  });
});
