// Generate a `compat.json` for an app from its source, without running it.
//
// The expected locations come from parsing the files here (Babel), never from what Inspa reports,
// so a generated manifest is an independent answer key. It picks host elements whose only child is
// literal text that no other candidate shares (`<th scope="col">Customer</th>`): the text gives a
// selector that needs no test id in the app, and the same element can take the direct text edit.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { SCHEMA_VERSION } from "./manifest.mjs";

const PRODUCT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SKIP_DIRS = new Set(["node_modules", "dist", "build", ".next", ".inspa", ".git", "coverage", "test", "tests", "__tests__", "e2e"]);
const SOURCE_FILE = /\.(tsx|jsx)$/;
const TEST_FILE = /\.(test|spec|stories)\.[jt]sx$/;
/** Tags whose literal text is safe to click and to retype. No links, buttons or options: a click there does something. */
const TEXT_TAGS = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "th",
  "td",
  "li",
  "dt",
  "dd",
  "label",
  "span",
  "strong",
  "em",
  "small",
  "figcaption",
  "caption",
  "legend",
]);

/** @babel/parser is a dependency of @inspa/vite-plugin; resolve it from there (no dependency of our own). */
function babelParse() {
  const require = createRequire(join(PRODUCT, "packages", "vite-plugin", "package.json"));
  return require("@babel/parser").parse;
}

/** Every .tsx/.jsx under `dir` that isn't a test, as sorted paths relative to it (forward slashes). */
export function listSourceFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
      const full = join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (SOURCE_FILE.test(entry.name) && !TEST_FILE.test(entry.name)) out.push(relative(dir, full).split("\\").join("/"));
    }
  };
  walk(dir);
  return out.sort();
}

/**
 * The text-only host elements of one file: `{ tag, text, source }` with `source` = "file:line:column"
 * of the opening tag's `<` (1-based line and column, the convention of `data-inspa-src`).
 */
export function textElements(code, relPath, parse = babelParse()) {
  let ast;
  try {
    ast = parse(code, { sourceType: "module", plugins: ["jsx", "typescript"], errorRecovery: true });
  } catch {
    return [];
  }
  const found = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return void node.forEach(visit);
    if (typeof node.type !== "string") return;
    if (node.type === "JSXElement") {
      const name = node.openingElement?.name;
      const kids = node.children ?? [];
      if (name?.type === "JSXIdentifier" && TEXT_TAGS.has(name.name) && kids.length === 1 && kids[0].type === "JSXText") {
        const text = kids[0].value.replace(/\s+/g, " ").trim();
        // Plain words only: entities, quotes and braces make brittle selectors and ambiguous edits.
        if (/^[A-Za-z][A-Za-z0-9 ,.'-]{2,39}$/.test(text) && node.loc)
          found.push({ tag: name.name, text, source: `${relPath}:${node.loc.start.line}:${node.loc.start.column + 1}` });
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "loc" || key === "leadingComments" || key === "trailingComments" || key === "innerComments" || key === "extra") continue;
      if (value && typeof value === "object") visit(value);
    }
  };
  visit(ast.program);
  return found;
}

const slug = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/**
 * A manifest for the app in `dir`. Every element is `optional` (a static scan can't know what the
 * route renders): one that isn't on the page is left out of the score, not counted as a miss.
 * `modes` defaults to today's build-plugin path only.
 */
export function generateManifest(dir, { name, route = "/", max = 8, modes = { plugin: { via: "plugin" } }, labels } = {}) {
  const parse = babelParse();
  const all = [];
  for (const rel of listSourceFiles(dir)) all.push(...textElements(readFileSync(join(dir, rel), "utf8"), rel, parse));
  const count = new Map();
  for (const el of all) count.set(el.text, (count.get(el.text) ?? 0) + 1);
  const unique = all.filter((el) => count.get(el.text) === 1);
  // Spread the picks over files instead of taking the first file's elements only.
  const byFile = new Map();
  for (const el of unique) byFile.set(el.source.split(":")[0], [...(byFile.get(el.source.split(":")[0]) ?? []), el]);
  const picked = [];
  for (let round = 0; picked.length < max; round++) {
    const row = [...byFile.values()].map((els) => els[round]).filter(Boolean);
    if (row.length === 0) break;
    picked.push(...row.slice(0, max - picked.length));
  }
  if (picked.length === 0)
    throw new Error(`no text-only elements found under ${dir}: write its compat.json by hand (https://inspa.app/docs/testing.html, "Compat harness")`);
  const ids = new Set();
  const elements = picked.map((el) => {
    let id = `${el.tag}-${slug(el.text)}`;
    for (let n = 2; ids.has(id); n++) id = `${el.tag}-${slug(el.text)}-${n}`;
    ids.add(id);
    return { id, selector: `${el.tag}:text-is(${JSON.stringify(el.text)})`, source: el.source, optional: true };
  });
  return {
    schemaVersion: SCHEMA_VERSION,
    name: name ?? slug(dir.split(/[\\/]/).filter(Boolean).pop() ?? "app"),
    ...(labels ? { labels } : {}),
    route,
    modes,
    elements,
    // If this (optional) element isn't on the page, the harness edits the first element that is.
    edit: { element: elements[0].id, text: "Compat harness edit" },
  };
}
