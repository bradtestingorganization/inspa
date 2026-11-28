/**
 * Tailwind v4 tokens (#749): a v4 app keeps its design tokens in CSS, inside
 * `@theme { ... }` (or `@theme inline { ... }`) blocks of a stylesheet that
 * `@import "tailwindcss"`. Find those stylesheets and read the theme custom
 * properties (`--color-*`, `--spacing*`, `--radius-*`, `--text-*`, `--font-*`,
 * `--shadow-*`) as tokens, so the Tokens tab, guardrails and agent context see them.
 *
 * Tailwind v3 (`tailwind.config.{js,cjs,mjs,ts}`) is not read: point `"tokens"` in
 * `inspa.config.json` at a CSS file instead (https://inspa.app/docs/use-in-your-repo.html).
 */
import { readFileSync } from "node:fs";

/** Theme namespaces read as tokens. `--spacing` alone (v4's base unit) counts too. */
const TOKEN_NAME = /^--(?:color-|spacing(?:-|$)|radius-|text-|font-|shadow-)/;

const IMPORTS_TAILWIND = /@import\s+(?:url\(\s*)?["']tailwindcss(?:\/[^"']*)?["']/;
const THEME_AT = /@theme\b/;

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** True if the stylesheet uses Tailwind v4 (`@import "tailwindcss"` or an `@theme` block). */
export function isTailwindV4Css(css: string): boolean {
  const s = stripComments(css);
  return IMPORTS_TAILWIND.test(s) || THEME_AT.test(s);
}

/**
 * Parse the custom properties declared in every `@theme` / `@theme inline` /
 * `@theme static …` block, keeping the token namespaces above. A `--x-*: initial`
 * reset (namespace clear) is skipped.
 */
export function parseTailwindTheme(css: string): Array<{ name: string; value: string }> {
  const s = stripComments(css);
  const out: Array<{ name: string; value: string }> = [];
  const at = /@theme\b[^{;]*\{/g;
  for (let m = at.exec(s); m; m = at.exec(s)) {
    // Find the matching close brace (blocks may nest, e.g. @keyframes inside @theme).
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < s.length && depth > 0; i++) {
      if (s[i] === "{") depth++;
      else if (s[i] === "}") depth--;
    }
    const body = s.slice(start, depth === 0 ? i - 1 : i);
    at.lastIndex = i;
    // Only top-level declarations of the block: drop nested blocks first.
    const flat = removeNestedBlocks(body);
    const re = /(--[A-Za-z0-9_*.-]+)\s*:\s*([^;{}]+)(?:;|$)/g;
    for (let d = re.exec(flat); d; d = re.exec(flat)) {
      const name = d[1]!;
      const value = d[2]!.trim();
      if (name.includes("*") || !TOKEN_NAME.test(name) || !value) continue;
      out.push({ name, value });
    }
  }
  return out;
}

/** `css` without its `@theme` blocks (comments removed too), for reading the rest of a v4 stylesheet. */
export function stripTailwindTheme(css: string): string {
  const s = stripComments(css);
  let out = "";
  let from = 0;
  const at = /@theme\b[^{;]*\{/g;
  for (let m = at.exec(s); m; m = at.exec(s)) {
    out += s.slice(from, m.index);
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < s.length && depth > 0; i++) {
      if (s[i] === "{") depth++;
      else if (s[i] === "}") depth--;
    }
    from = i;
    at.lastIndex = i;
  }
  return out + s.slice(from);
}

function removeNestedBlocks(body: string): string {
  let out = "";
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === "{") {
      depth++;
      // Drop the selector/at-rule prelude that opened this block.
      if (depth === 1) out = out.replace(/[^;{}]*$/, "");
    } else if (c === "}") depth = Math.max(0, depth - 1);
    else if (depth === 0) out += c;
  }
  return out;
}

/** The Tailwind v4 stylesheets among `files` (absolute paths): `.css` files that import Tailwind or declare `@theme`. */
export function findTailwindCssFiles(files: readonly string[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    if (!f.endsWith(".css")) continue;
    let text: string;
    try {
      text = readFileSync(f, "utf8");
    } catch {
      continue;
    }
    if (isTailwindV4Css(text)) out.push(f);
  }
  return out;
}
