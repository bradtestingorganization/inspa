#!/usr/bin/env node
// Copies the built overlay modules into the CLI's dist (#1423), so the local proxy
// (src/proxy/) can serve them at /__inspa/overlay/* from the published `inspa` package.
//
//   node scripts/copy-overlay.mjs [from] [to]
//
// Defaults: from = ../overlay/dist (@inspa/overlay's build, #140), to = dist/overlay (both relative to packages/cli).
// The browser loads the overlay as one module, `client.bundle.js` (the proxy serves it for `client.js`): the
// modules import their protocol constants from `@inspa/protocol/overlay/constants` (#51), which the bundle inlines
// and a browser could not resolve on its own. Only `.js` files are copied (no .d.ts, no maps).
// Runs after `tsc` in the CLI's `build` script; @inspa/overlay must be built first
// (the root `npm run build` and `pree2e` already build it before the CLI).
import { cpSync, existsSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const from = path.resolve(process.argv[2] ?? path.join(pkg, "..", "overlay", "dist"));
const to = path.resolve(process.argv[3] ?? path.join(pkg, "dist", "overlay"));

// Both are required: `client.js` marks a built overlay (the CLI's proxyObstacle checks it) and `client.bundle.js` is
// what the browser runs. Without the bundle the page would get no overlay, so a missing one fails the build here.
for (const file of ["client.js", "client.bundle.js"]) {
  if (!existsSync(path.join(from, file))) {
    console.error(`copy-overlay: ${path.join(from, file)} not found. Build @inspa/overlay first.`);
    process.exit(1);
  }
}
rmSync(to, { recursive: true, force: true });
cpSync(from, to, {
  recursive: true,
  filter: (src) => statSync(src).isDirectory() || src.endsWith(".js"),
});
