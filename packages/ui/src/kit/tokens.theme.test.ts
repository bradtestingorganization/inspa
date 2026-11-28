// The pinned editor theme in CSS (#218, master doc > DS-Dark): `<html data-theme="light">` gives the light tokens even
// when the OS is dark, and data-theme="dark" gives the dark ones even when it is light. The rules live in
// theme-force.css, which scripts/theme-force.mjs makes from tokens.css (theme-force.test.ts keeps it fresh), and
// styles.css loads it after tokens.css. Parses the files (vitest stubs CSS imports, and jsdom has no media queries).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Not `new URL(...)`: in jsdom that is jsdom's URL class, which node's fileURLToPath rejects.
const src = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f: string) => readFileSync(join(src, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The body of the first `{...}` block at or after `from`, with nested braces balanced. */
function blockAfter(css: string, from: number): string {
  if (from < 0) throw new Error("selector not found");
  const open = css.indexOf("{", from);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error("unbalanced braces");
}

function value(body: string, prop: string): string | undefined {
  return new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`).exec(body)?.[1]?.trim();
}

const OS_DARK = "@media (prefers-color-scheme: dark)";
const tokens = read("tokens.css");
const force = read("theme-force.css");

const lightPaper = value(blockAfter(tokens, tokens.search(/^:root\s*\{/m)), "--paper");
const osDarkInTokens = blockAfter(tokens, tokens.indexOf(OS_DARK));
const osDarkPaper = value(blockAfter(osDarkInTokens, osDarkInTokens.search(/:root\s*\{/)), "--paper");

describe("pinned editor theme (#218)", () => {
  it("tokens.css: light --paper is #fbfaf6 and the OS-dark block re-mixes it to #211f1c", () => {
    expect(lightPaper).toBe("#fbfaf6");
    expect(osDarkPaper).toBe("#211f1c");
  });

  it('[data-theme="light"] inside the OS-dark media query gives the light --paper #fbfaf6', () => {
    const osDark = blockAfter(force, force.indexOf(OS_DARK));
    const pinnedLight = blockAfter(osDark, osDark.indexOf(':root[data-theme="light"]'));
    expect(value(pinnedLight, "--paper")).toBe("#fbfaf6");
    expect(value(pinnedLight, "--paper")).toBe(lightPaper);
    expect(value(pinnedLight, "color-scheme")).toBe("light");
  });

  it('[data-theme="dark"] gives the dark --paper #211f1c whatever the OS says', () => {
    const at = force.indexOf(':root[data-theme="dark"]');
    expect(at).toBeLessThan(force.indexOf(OS_DARK)); // top level, not inside a media query
    expect(value(blockAfter(force, at), "--paper")).toBe("#211f1c");
  });

  it("wins over tokens.css's OS-dark :root: one more attribute, and styles.css loads it after tokens.css", () => {
    // :root[data-theme] is (0,2,0) against :root's (0,1,0), so it wins whatever the order; the order is a second guard.
    expect(osDarkInTokens).toMatch(/:root\s*\{/);
    const styles = read("styles.css");
    const t = styles.indexOf('@import "./tokens.css";');
    const f = styles.indexOf('@import "./theme-force.css";');
    expect(t).toBeGreaterThanOrEqual(0);
    expect(f).toBeGreaterThan(t);
  });
});
