// Build tokens.resolver.json (DTCG Resolver Module 2025.10: a `base` set, then a `theme` modifier whose contexts
// are light (the default) and dark) into src/tokens.css: the base set and the default context on :root, every other
// context's own tokens on [data-theme="<context>"]. Token files are DTCG 2025.10 (colour and dimension `$value`s
// are objects, `$type` is inherited from groups, `{a.b.c}` aliases). A token path becomes a custom property
// (`color.brand.500` -> `--color-brand-500`); an alias becomes var(). brand.resolver.json (brand x theme) is not
// built: it is the read-only matrix case.
// `node build-tokens.mjs` writes the file; `node build-tokens.mjs --check` exits 1 if it is out of date.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const RESOLVER = "tokens.resolver.json";
const OUT = join(here, "src", "tokens.css");

const cssName = (path) => `--${path.join("-")}`;
const pointer = (doc, ref) => ref.replace(/^#\//, "").split("/").reduce((node, key) => node?.[key], doc);

/** Every token in document order: { path, type, value }, `$type` inherited from the closest group. */
export function tokens(node, path = [], type = undefined, out = []) {
  const own = node?.$type ?? type;
  if (node && typeof node === "object" && "$value" in node) {
    out.push({ path, type: own, value: node.$value });
    return out;
  }
  for (const [k, v] of Object.entries(node ?? {})) if (!k.startsWith("$")) tokens(v, [...path, k], own, out);
  return out;
}

/** A `$value` as CSS text. */
export function cssValue(v, type) {
  if (typeof v === "string") return v.replace(/^\{([^}]+)\}$/, (_, ref) => `var(${cssName(ref.split("."))})`);
  if (Array.isArray(v)) return v.map((f) => (/[\s,]/.test(f) ? JSON.stringify(f) : f)).join(", ");
  if (type === "color") return v.hex ?? `color(${v.colorSpace} ${v.components.join(" ")}${v.alpha === undefined || v.alpha === 1 ? "" : ` / ${v.alpha}`})`;
  if (type === "dimension") return `${v.value}${v.unit}`;
  throw new Error(`no CSS for a ${type} object value`);
}

/**
 * The resolver's layers in resolution order: [{ set } | { modifier, contexts: { name: files }, default }], each
 * file a path relative to the fixture. `read(file)` returns a file's text.
 */
export function layers(resolver) {
  return resolver.resolutionOrder.map(({ $ref }) => {
    const [kind, name] = $ref.replace(/^#\//, "").split("/");
    const node = pointer(resolver, $ref);
    if (kind === "sets") return { set: name, files: node.sources.map((s) => s.$ref) };
    const contexts = Object.fromEntries(Object.entries(node.contexts).map(([c, srcs]) => [c, srcs.map((s) => s.$ref)]));
    return { modifier: name, contexts, default: node.default };
  });
}

export function buildCss(resolver, read) {
  const rows = (files) => files.flatMap((f) => tokens(JSON.parse(read(f)))).map((t) => `  ${cssName(t.path)}: ${cssValue(t.value, t.type)};`);
  const root = [];
  const blocks = [];
  const all = layers(resolver);
  if (all.filter((l) => l.modifier).length > 1) throw new Error("two or more modifiers: a matrix, not built");
  for (const l of all) {
    if (l.set) root.push(...rows(l.files));
    else {
      root.push(...rows(l.contexts[l.default]));
      for (const [c, files] of Object.entries(l.contexts)) if (c !== l.default) blocks.push(`[data-theme="${c}"] {\n${rows(files).join("\n")}\n}\n`);
    }
  }
  const parts = [`:root {\n${root.join("\n")}\n}\n`, ...blocks];
  return `/* Generated from ${RESOLVER} by build-tokens.mjs. Do not edit: edit the token files and run \`npm run tokens\`. */\n${parts.join("\n")}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const read = (f) => readFileSync(join(here, f), "utf8");
  const css = buildCss(JSON.parse(read(RESOLVER)), read);
  if (process.argv.includes("--check")) {
    if (readFileSync(OUT, "utf8") !== css) {
      console.error("src/tokens.css is out of date: run `npm run tokens`");
      process.exit(1);
    }
  } else {
    writeFileSync(OUT, css);
  }
}
