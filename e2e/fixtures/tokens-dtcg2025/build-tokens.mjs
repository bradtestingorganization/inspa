// Build tokens/tokens.json (DTCG 2025.10: colour and dimension `$value`s are objects, `$type` is inherited from the
// closest group, aliases are `{a.b.c}` or a whole-token `{ "$ref": "#/a/b/c/$value" }`, one property-level `$ref`
// inside a colour's components, per-mode values in `$extensions.mode`) into src/tokens.css: base values on :root,
// each mode's values on [data-theme="<mode>"]. A token path becomes a custom property (`color.brand.500` ->
// `--color-brand-500`); an alias becomes var(); a colour is its `hex` when it has one, else `color(<space> c1 c2 c3
// [/ alpha])`; a dimension is `<value><unit>`; a font family list is joined with commas.
// `node build-tokens.mjs` writes the file; `node build-tokens.mjs --check` exits 1 if it is out of date.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SOURCE = join(here, "tokens", "tokens.json");
const OUT = join(here, "src", "tokens.css");

const cssName = (path) => `--${path.join("-")}`;
/** A JSON Pointer (`#/a/b/$value/components/0`) into `doc`. */
const pointer = (doc, ref) =>
  ref
    .replace(/^#\//, "")
    .split("/")
    .map((p) => p.replaceAll("~1", "/").replaceAll("~0", "~"))
    .reduce((node, key) => node?.[key], doc);
/** A whole-token `$ref` (`#/a/b/$value`) as the token's path, or null. */
const refPath = (ref) => (/^#\/(.+)\/\$value$/.exec(ref)?.[1].split("/") ?? null);

/** Every token in document order: { path, type, value, modes }, `$type` inherited from the closest group. */
export function tokens(node, path = [], type = undefined, out = []) {
  const own = node?.$type ?? type;
  if (node && typeof node === "object" && "$value" in node) {
    out.push({ path, type: own, value: node.$value, modes: node.$extensions?.mode ?? {} });
    return out;
  }
  for (const [k, v] of Object.entries(node ?? {})) if (!k.startsWith("$")) tokens(v, [...path, k], own, out);
  return out;
}

/** A `$value` as CSS text. `doc` resolves property-level `$ref`s. */
export function cssValue(v, type, doc) {
  if (typeof v === "string") return v.replace(/^\{([^}]+)\}$/, (_, ref) => `var(${cssName(ref.split("."))})`);
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.map((f) => (/[\s,]/.test(f) ? JSON.stringify(f) : f)).join(", ");
  if (v && typeof v.$ref === "string") {
    const path = refPath(v.$ref);
    if (!path) throw new Error(`${v.$ref}: not a whole-token reference`);
    return `var(${cssName(path)})`;
  }
  const num = (c) => (c && typeof c === "object" && "$ref" in c ? pointer(doc, c.$ref) : c);
  if (type === "color") {
    if (v.hex) return v.hex;
    const alpha = v.alpha === undefined || v.alpha === 1 ? "" : ` / ${v.alpha}`;
    return `color(${v.colorSpace} ${v.components.map(num).join(" ")}${alpha})`;
  }
  if (type === "dimension") return `${v.value}${v.unit}`;
  throw new Error(`no CSS for a ${type} object value`);
}

export function buildCss(json) {
  const all = tokens(json);
  const block = (selector, rows) => `${selector} {\n${rows.map(([n, v]) => `  ${n}: ${v};`).join("\n")}\n}\n`;
  const modes = [...new Set(all.flatMap((t) => Object.keys(t.modes)))];
  const parts = [block(":root", all.map((t) => [cssName(t.path), cssValue(t.value, t.type, json)]))];
  for (const mode of modes) {
    const rows = all.filter((t) => mode in t.modes).map((t) => [cssName(t.path), cssValue(t.modes[mode], t.type, json)]);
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
