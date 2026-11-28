#!/usr/bin/env node
// Minifies the plugin's built `dist/` in place, after `tsc` (#1734): the published plugin is minified JavaScript
// with no source maps.
//
//   node scripts/build-dist.mjs [distDir]
//
// 1. Every `moduleCode` template (src/codegen.ts: the code of the client, harness and prototype modules the
//    plugin generates at run time) is minified on its own: each `${…}` becomes a placeholder, the text is
//    minified, and the expressions go back where they were. Names the template declares are shortened, names it
//    only uses are kept.
// 2. Every `.js` file is minified whole with the build's own minifier (oxc, through Vite): comments, whitespace
//    and local names go; nothing is reordered or dropped (no compress pass), so the code does what it did.
// 3. Source maps are deleted.
// Type declarations stay in dist/ and are published with the package; they import @inspa/protocol's types, which is
// why it is a dependency (#51).
// Running it again on a minified dist/ changes nothing (tsc's incremental build only rewrites changed files).
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import { minifySync } from "vite";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Whitespace removal and name mangling only: no compression, no source maps. */
const FILE_OPTIONS = { compress: false, mangle: true, codegen: { removeWhitespace: true }, sourcemap: false };
/** A template is a fragment of a module: its own top-level names are shortened too. */
const TEMPLATE_OPTIONS = { compress: false, mangle: { toplevel: true }, codegen: { removeWhitespace: true }, sourcemap: false };
const HOLE = /"__inspa_hole_(\d+)__"|'__inspa_hole_(\d+)__'|__inspa_hole_(\d+)__/g;

function minify(name, code, options) {
  const r = minifySync(name, code, options);
  if (r.errors?.length) throw new Error(`${name}: cannot minify: ${r.errors[0].message ?? r.errors[0]}`);
  return r.code;
}

/** Escapes text so that a template literal's cooked value is exactly that text. */
const templateText = (s) => s.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");

/** The local name `moduleCode` is imported under in this file, or null. */
function tagName(ast) {
  for (const node of ast.program.body) {
    if (node.type !== "ImportDeclaration" || !/(^|\/)codegen\.js$/.test(node.source.value)) continue;
    for (const s of node.specifiers) if (s.type === "ImportSpecifier" && (s.imported.name ?? s.imported.value) === "moduleCode") return s.local.name;
  }
  return null;
}

/** The minified text of one template, with `${…}` put back: what goes between the backticks. */
export function minifyTemplate(quasi, source, where) {
  let code = "";
  quasi.quasis.forEach((q, i) => {
    if (q.value.cooked == null) throw new Error(`${where}: a moduleCode template has an invalid escape`);
    code += q.value.cooked;
    if (i < quasi.expressions.length) code += /\b(?:from|import)\s*$/.test(q.value.cooked) ? `"__inspa_hole_${i}__"` : `__inspa_hole_${i}__`;
  });
  const min = minify("template.js", code, TEMPLATE_OPTIONS);
  let out = "";
  let at = 0;
  const seen = new Set();
  for (const m of min.matchAll(HOLE)) {
    const i = Number(m[1] ?? m[2] ?? m[3]);
    if (seen.has(i)) throw new Error(`${where}: \${…} number ${i} appears twice after minifying`);
    seen.add(i);
    const e = quasi.expressions[i];
    out += templateText(min.slice(at, m.index)) + "${" + source.slice(e.start, e.end) + "}";
    at = m.index + m[0].length;
  }
  if (seen.size !== quasi.expressions.length) throw new Error(`${where}: a \${…} was lost while minifying`);
  return out + templateText(min.slice(at));
}

/** One built file, minified: its `moduleCode` templates first, then the whole file. */
export function minifyFile(code, name = "file.js") {
  const ast = parse(code, { sourceType: "module" });
  const tag = tagName(ast);
  if (tag) {
    const edits = [];
    const stack = [ast.program];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== "object") continue;
      if (Array.isArray(node)) {
        stack.push(...node);
        continue;
      }
      if (node.type === "TaggedTemplateExpression" && node.tag.type === "Identifier" && node.tag.name === tag) {
        const where = `${name}:${node.loc.start.line}`;
        edits.push({ start: node.quasi.start, end: node.quasi.end, text: "`" + minifyTemplate(node.quasi, code, where) + "`" });
        continue; // the expressions inside were copied as they are; the file pass minifies them
      }
      for (const key in node) if (key !== "loc" && node[key] && typeof node[key] === "object") stack.push(node[key]);
    }
    edits.sort((a, b) => b.start - a.start);
    for (const e of edits) code = code.slice(0, e.start) + e.text + code.slice(e.end);
  }
  return minify(name, code, FILE_OPTIONS);
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = path.resolve(process.argv[2] ?? path.join(pkg, "dist"));
  let minified = 0;
  let maps = 0;
  for (const file of walk(dist)) {
    if (file.endsWith(".map")) {
      rmSync(file);
      maps++;
    } else if (file.endsWith(".js")) {
      const code = readFileSync(file, "utf8");
      const out = minifyFile(code, path.relative(dist, file));
      if (out !== code) {
        writeFileSync(file, out);
        minified++;
      }
    }
  }
  console.log(`[build-dist] ${minified} file(s) minified, ${maps} source map(s) removed in ${path.relative(process.cwd(), dist) || "."}`);
  await bundleOverlay(dist);
}

/**
 * 4. The overlay as one module (`overlay/client.bundle.js`): the client is ~90 small modules, and every screen on the
 *    canvas is its own page, so each frame asked the dev server for all of them (1,472 requests for 16 screens). The
 *    plugin and the CLI's proxy serve this file in place of `client.js` when it is there (OVERLAY_BUNDLE). It is the
 *    same code, bundled by Vite's own bundler (rolldown) and minified like every other file. If the bundler cannot be
 *    loaded, nothing is written and the modules are served one by one, as before.
 */
export async function bundleOverlay(dist) {
  const entry = path.join(dist, "overlay", "client.js");
  const out = path.join(dist, "overlay", "client.bundle.js");
  rmSync(out, { force: true });
  let rolldown;
  try {
    ({ rolldown } = await import("rolldown"));
  } catch {
    console.warn("[build-dist] rolldown not found: the overlay is served as separate modules");
    return;
  }
  const bundle = await rolldown({ input: entry, platform: "browser", logLevel: "warn" });
  try {
    const { output } = await bundle.generate({ format: "esm", codeSplitting: false });
    const code = output.find((o) => o.type === "chunk" && o.isEntry)?.code;
    if (!code) throw new Error("rolldown produced no entry chunk for the overlay");
    writeFileSync(out, minifyFile(code, "overlay/client.bundle.js"));
  } finally {
    await bundle.close();
  }
  console.log(`[build-dist] overlay bundled into ${path.relative(process.cwd(), out)}`);
}
