// The chrome theme (Ink v8): theme-force.css is made from tokens.css by scripts/theme-force.mjs and must not drift.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without type declarations
import { themeForceCss, withKitTokens } from "../scripts/theme-force.mjs";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8").replace(/\r\n/g, "\n");

describe("theme-force.css (Ink v8)", () => {
  it("is exactly what tokens.css makes: run `node packages/ui/scripts/theme-force.mjs` (from product/) after a token change", () => {
    expect(read("./theme-force.css")).toBe(themeForceCss(withKitTokens(read("./tokens.css"))));
  });

  it("pins dark and light with the same properties tokens.css switches", () => {
    const css = read("./theme-force.css");
    expect(css).toMatch(/:root\[data-theme="dark"\] \{[^}]*--paper: #211f1c;[^}]*--on-sel: #0c1238;[^}]*--ip-gray-1: #1a1a1a;[^}]*color-scheme: dark;/);
    expect(css).toMatch(
      /@media \(prefers-color-scheme: dark\) \{\s*:root\[data-theme="light"\] \{[^}]*--paper: #fafafa;[^}]*--on-sel: #ffffff;[^}]*--ip-gray-1: #ffffff;/,
    );
  });
});
