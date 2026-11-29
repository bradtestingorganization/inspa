#!/usr/bin/env node
// Copies the wireframe kit drafts import (@inspa/kit's wireframe.js and wireframe.css, #713) into the CLI's dist, so
// a packaged inspa (the published `inspa` package, the desktop app's bundle) has the kit to give the dev servers it
// starts as INSPA_KIT_DIR (src/kit-dir.ts). @inspa/kit is private and never installed next to a packaged CLI.
//
//   node scripts/copy-kit.mjs [from] [to]
//
// Defaults: from = ../kit (packages/kit, plain files with no build), to = dist/kit (both relative to packages/cli).
// Runs after `tsc` in the CLI's `build` script. A missing kit file fails the build: drafts would break without it.
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const from = path.resolve(process.argv[2] ?? path.join(pkg, "..", "kit"));
const to = path.resolve(process.argv[3] ?? path.join(pkg, "dist", "kit"));

const FILES = ["wireframe.js", "wireframe.css"];
for (const file of FILES) {
  if (!existsSync(path.join(from, file))) {
    console.error(`copy-kit: ${path.join(from, file)} not found.`);
    process.exit(1);
  }
}
rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
for (const file of FILES) copyFileSync(path.join(from, file), path.join(to, file));
