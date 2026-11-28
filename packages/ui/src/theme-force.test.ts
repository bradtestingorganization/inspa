// The chrome theme (Ink v8): theme-force.css is made from tokens.css by scripts/theme-force.mjs and must not drift.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without type declarations
import { themeForceCss } from "../scripts/theme-force.mjs";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

describe("theme-force.css (Ink v8)", () => {
  it("is exactly what tokens.css makes: run `node packages/ui/scripts/theme-force.mjs` (from product/) after a token change", () => {
    expect(read("./theme-force.css")).toBe(themeForceCss(read("./tokens.css")));
  });

  it("pins dark and light with the same properties tokens.css switches", () => {
    const css = read("./theme-force.css");
    expect(css).toMatch(/:root\[data-theme="dark"\] \{[^}]*--ip-bg: var\(--ip-gray-1\);[^}]*color-scheme: dark;/);
    expect(css).toMatch(/@media \(prefers-color-scheme: dark\) \{\s*:root\[data-theme="light"\] \{[^}]*--ip-gray-1: #ffffff;/);
  });
});
