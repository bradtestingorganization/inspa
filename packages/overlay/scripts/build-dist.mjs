#!/usr/bin/env node
// Minifies the overlay's built `dist/` in place, after `tsc` (#1734), and bundles the client into one module.
// Moved from @inspa/vite-plugin's scripts/build-dist.mjs with the overlay (#140): the same steps on the same files.
//
//   node scripts/build-dist.mjs [distDir]
//
// 1. Every `.js` file is minified whole with the build's own minifier (oxc, through Vite): comments, whitespace
//    and local names go; nothing is reordered or dropped (no compress pass), so the code does what it did.
//    (The overlay has no `moduleCode` templates: those are the plugin's, src/codegen.ts there.)
// 2. Source maps are deleted.
// 3. The client is bundled into `client.bundle.js` (bundleOverlay below).
// Running it again on a minified dist/ changes nothing (tsc's incremental build only rewrites changed files).
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { minifySync } from "vite";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Whitespace removal and name mangling only: no compression, no source maps. */
const FILE_OPTIONS = { compress: false, mangle: true, codegen: { removeWhitespace: true }, sourcemap: false };

export function minifyFile(code, name = "file.js") {
  const r = minifySync(name, code, FILE_OPTIONS);
  if (r.errors?.length) throw new Error(`${name}: cannot minify: ${r.errors[0].message ?? r.errors[0]}`);
  return r.code;
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

/**
 * The overlay as one module (`client.bundle.js`): the client is ~90 small modules, and every screen on the canvas is
 * its own page, so each frame asked the dev server for all of them (1,472 requests for 16 screens). The plugin and
 * the CLI's proxy serve this file in place of `client.js` when it is there (OVERLAY_BUNDLE). It is the same code,
 * bundled by Vite's own bundler (rolldown) and minified like every other file. The bundle is required (#51): the
 * overlay imports its protocol constants from `@inspa/protocol/overlay/constants`, a bare specifier a browser cannot
 * resolve, so the modules alone do not load in the app frame. The bundle inlines that module (it has no imports,
 * so no zod comes with it). Rolldown ships with Vite, which this script already needs.
 */
export async function bundleOverlay(dist) {
  const entry = path.join(dist, "client.js");
  const out = path.join(dist, "client.bundle.js");
  rmSync(out, { force: true });
  let rolldown;
  try {
    ({ rolldown } = await import("rolldown"));
  } catch (err) {
    throw new Error("[build-dist] cannot load rolldown, so the overlay cannot be bundled (and its modules do not load alone in a browser)", { cause: err });
  }
  const bundle = await rolldown({ input: entry, platform: "browser", logLevel: "warn" });
  try {
    const { output } = await bundle.generate({ format: "esm", codeSplitting: false });
    const code = output.find((o) => o.type === "chunk" && o.isEntry)?.code;
    if (!code) throw new Error("rolldown produced no entry chunk for the overlay");
    writeFileSync(out, minifyFile(code, "client.bundle.js"));
  } finally {
    await bundle.close();
  }
  console.log(`[build-dist] overlay bundled into ${path.relative(process.cwd(), out)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = path.resolve(process.argv[2] ?? path.join(pkg, "dist"));
  let minified = 0;
  let maps = 0;
  for (const file of walk(dist)) {
    if (file.endsWith(".map")) {
      rmSync(file);
      maps++;
    } else if (file.endsWith(".js") && path.basename(file) !== "client.bundle.js") {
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
