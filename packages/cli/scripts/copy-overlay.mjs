#!/usr/bin/env node
// Copies the built overlay modules into the CLI's dist (#1423), so the local proxy
// (src/proxy/) can serve them at /__inspa/overlay/* from the published `inspa` package.
//
//   node scripts/copy-overlay.mjs [from] [to]
//
// Defaults: from = ../vite-plugin/dist/overlay, to = dist/overlay (both relative to packages/cli).
// The overlay modules only import each other by relative path (no bare imports), so the
// browser loads them as they are: no bundler. Only `.js` files are copied (no .d.ts, no maps).
// Runs after `tsc` in the CLI's `build` script; @inspa/vite-plugin must be built first
// (the root `npm run build` and `pree2e` already build it before the CLI).
import { cpSync, existsSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const from = path.resolve(process.argv[2] ?? path.join(pkg, "..", "vite-plugin", "dist", "overlay"));
const to = path.resolve(process.argv[3] ?? path.join(pkg, "dist", "overlay"));

if (!existsSync(path.join(from, "client.js"))) {
  console.error(`copy-overlay: ${path.join(from, "client.js")} not found. Build @inspa/vite-plugin first.`);
  process.exit(1);
}
rmSync(to, { recursive: true, force: true });
cpSync(from, to, {
  recursive: true,
  filter: (src) => statSync(src).isDirectory() || src.endsWith(".js"),
});
