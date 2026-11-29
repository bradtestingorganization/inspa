// The desktop window's ground before the first paint (#723, master doc › E14 SY-4 "Two themes") is the editor's
// --paper, light and dark, from @inspa/kit/tokens.css. The shell writes it as numbers (src-tauri/src/system.rs), so
// this test runs on every PR, also the token-only ones the desktop workflow's path filter skips, and fails when the
// tokens move and the shell doesn't.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const TOKENS = read("../../../packages/kit/tokens.css");
const SYSTEM = read("../src-tauri/src/system.rs");

/** `--name: #rrggbb` in `css` as [r, g, b]. */
function token(css: string, name: string): number[] {
  const m = css.match(new RegExp(`${name}:\\s*#([0-9a-fA-F]{6})\\s*;`));
  if (!m) throw new Error(`no ${name} with a #rrggbb value`);
  return [0, 2, 4].map((i) => Number.parseInt(m[1].slice(i, i + 2), 16));
}

/** The body of the first `{ ... }` after `start` (one level of nesting). */
function block(css: string, start: number): string {
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error("unclosed block");
}

/** `pub const NAME: [u8; 4] = [r, g, b, a];` in system.rs. */
function rust(name: string): number[] {
  const m = SYSTEM.match(new RegExp(`pub const ${name}: \\[u8; 4\\] = \\[([^\\]]+)\\];`));
  if (!m) throw new Error(`no ${name} in system.rs`);
  return m[1].split(",").map((n) => Number(n.trim()));
}

describe("desktop window ground (SY-4)", () => {
  const light = block(TOKENS, TOKENS.indexOf(":root"));
  const dark = block(TOKENS, TOKENS.indexOf("@media (prefers-color-scheme: dark)"));

  it("is the light theme's --paper, opaque", () => {
    expect(rust("LIGHT_BACKGROUND")).toEqual([...token(light, "--paper"), 255]);
  });

  it("is DS-Dark's --paper in dark, opaque", () => {
    expect(rust("DARK_BACKGROUND")).toEqual([...token(dark, "--paper"), 255]);
  });

  it("is what the first page's body paints: --ip-bg is --paper", () => {
    const ui = read("../../../packages/ui/src/tokens.css");
    expect(ui).toMatch(/--ip-bg:\s*var\(--paper\);/);
    expect(read("../../../packages/ui/src/base.css")).toMatch(/body \{[^}]*background: var\(--ip-bg\)/);
  });

  it("holds no colour literal in the shell", () => {
    expect(SYSTEM).not.toMatch(/#[0-9a-fA-F]{6}\b/);
  });
});
