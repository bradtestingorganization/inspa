// Build tokens/tokens.json (W3C design tokens: `$value`, `$type`, `{a.b.c}` aliases, per-mode values in
// `$extensions.mode`) into src/tokens.css: base values on :root, each mode's values on [data-theme="<mode>"].
// A token path becomes a custom property (`color.brand.500` -> `--color-brand-500`); an alias becomes var().
// `node build-tokens.mjs` writes the file; `node build-tokens.mjs --check` exits 1 if it is out of date.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SOURCE = join(here, "tokens", "tokens.json");
const OUT = join(here, "src", "tokens.css");

const cssName = (path) => `--${path.join("-")}`;
const cssValue = (v) => String(v).replace(/^\{([^}]+)\}$/, (_, ref) => `var(${cssName(ref.split("."))})`);

/** Every token in document order: { path, value, modes }. */
function tokens(node, path = [], out = []) {
  if (node && typeof node === "object" && "$value" in node) {
    out.push({ path, value: node.$value, modes: node.$extensions?.mode ?? {} });
    return out;
  }
  for (const [k, v] of Object.entries(node ?? {})) if (!k.startsWith("$")) tokens(v, [...path, k], out);
  return out;
}

export function buildCss(json) {
  const all = tokens(json);
  const block = (selector, rows) => `${selector} {\n${rows.map(([n, v]) => `  ${n}: ${cssValue(v)};`).join("\n")}\n}\n`;
  const modes = [...new Set(all.flatMap((t) => Object.keys(t.modes)))];
  const parts = [block(":root", all.map((t) => [cssName(t.path), t.value]))];
  for (const mode of modes) {
    const rows = all.filter((t) => mode in t.modes).map((t) => [cssName(t.path), t.modes[mode]]);
    parts.push(block(`[data-theme="${mode}"]`, rows));
  }
  return `/* Generated from tokens/tokens.json by build-tokens.mjs. Do not edit: edit tokens.json and run \`npm run tokens\`. */\n${parts.join("\n")}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const css = buildCss(JSON.parse(readFileSync(SOURCE, "utf8")));
  if (process.argv.includes("--check")) {
    if (readFileSync(OUT, "utf8") !== css) {
      console.error("src/tokens.css is out of date: run `npm run tokens`");
      process.exit(1);
    }
  } else {
    writeFileSync(OUT, css);
  }
}
