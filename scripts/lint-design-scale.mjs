#!/usr/bin/env node
// Corners and text sizes come from the design system's scale, not from numbers picked per screen. Master doc: V3 boards'
// `--r-1` to `--r-5`, and Foundations > Type. A plain px `border-radius`, `font-size` or `font` size in the editor's,
// the kit's or Home's CSS fails lint.
//
//   node scripts/lint-design-scale.mjs          say which lines are off the scale (exit 1)
//   node scripts/lint-design-scale.mjs --fix    put each one on the nearest step
//
// Left alone: corners of 2 px and under (marks, not controls), sizes scaled with the canvas (`calc(8 * var(--v-px))`),
// the token files, and the wireframe kit, which is drawn in the user's page.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOTS = ["packages/kit", "packages/editor/src", "packages/ui/src"];
const SKIP_DIRS = new Set(["node_modules", "dist", "test", "__fixtures__", "draft-host"]);
const SKIP_FILE = /^(?:tokens.*|theme-force|wireframe|live-mark)\.css$/;

/** The step for a corner, or null for one that stays a number. */
export function radiusToken(px) {
  if (px <= 2) return null;
  if (px <= 5) return "--r-1"; // 4: chips, small marks
  if (px <= 7) return "--r-2"; // 6: rows, fields, small buttons
  if (px <= 11) return "--r-3"; // 9: controls, and anything set into an island
  if (px <= 16) return "--r-4"; // 14: islands, menus, cards
  if (px <= 24) return "--r-5"; // 20: dialogs
  return "--r-pill";
}

/** The step for a text size. */
export function sizeToken(px) {
  if (px <= 10) return "--fs-mark";
  if (px < 11.5) return "--fs-label";
  if (px < 12.5) return "--fs-small";
  if (px < 14) return "--fs-ui";
  if (px < 16) return "--fs-body";
  if (px <= 21) return "--fs-heading";
  return "--fs-title";
}

const DECL = /(^|[\s;{])(border-(?:(?:top|bottom)-(?:left|right)-)?radius|font-size|font)(\s*:\s*)([^;{}]+)/g;

function onScale(prop, value) {
  if (prop.endsWith("radius")) {
    return value
      .replace(/var\((--r-[\w]+),\s*[\d.]+px\)/g, "var($1)")
      .replace(/(^|\s)([\d.]+)px(?=\s|$|\/)/g, (m, before, n) => {
        const token = radiusToken(Number(n));
        return token ? `${before}var(${token})` : m;
      });
  }
  // In `font`, only the size, never the line height after the "/".
  const slash = value.search(/\/(?![^(]*\))/);
  const size = slash < 0 ? value : value.slice(0, slash);
  return size.replace(/(^|\s)([\d.]+)px(?=\s|$)/, (_m, before, n) => `${before}var(${sizeToken(Number(n))})`) + (slash < 0 ? "" : value.slice(slash));
}

/** `css` on the scale, and what was off it. Comments are left as they are. */
export function scan(css) {
  const found = [];
  let line = 1;
  const fixed = css
    .split(/(\/\*[\s\S]*?\*\/)/)
    .map((part) => {
      const start = line;
      line += part.split("\n").length - 1;
      if (part.startsWith("/*")) return part;
      return part.replace(DECL, (all, before, prop, colon, value, at) => {
        const next = onScale(prop, value);
        if (next === value) return all;
        found.push({ line: start + part.slice(0, at + before.length).split("\n").length - 1, was: `${prop}: ${value.trim()}`, now: next.trim() });
        return `${before}${prop}${colon}${next}`;
      });
    })
    .join("");
  return { fixed, found };
}

function cssFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return SKIP_DIRS.has(e.name) ? [] : cssFiles(join(dir, e.name));
    return e.name.endsWith(".css") && !SKIP_FILE.test(e.name) ? [join(dir, e.name)] : [];
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const fix = process.argv.includes("--fix");
  let off = 0;
  for (const file of ROOTS.flatMap((r) => cssFiles(join(root, r)))) {
    const { fixed, found } = scan(readFileSync(file, "utf8"));
    off += found.length;
    if (fix && found.length) writeFileSync(file, fixed);
    if (!fix) for (const f of found) console.error(`${relative(root, file).split(sep).join("/")}:${f.line}: ${f.was} is off the design scale, use ${f.now}`);
  }
  if (fix) console.log(`${off} put on the scale`);
  else if (off) {
    console.error(`\n${off} corners or text sizes are off the design scale. Run: node scripts/lint-design-scale.mjs --fix`);
    process.exit(1);
  }
}
