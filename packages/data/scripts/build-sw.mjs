#!/usr/bin/env node
// Bundles the data service worker (DA-1) into one classic-script file, `dist/sw.bundle.js`, after tsc.
// Only the pure matcher goes in (no Node API); the daemon serves this file at /__inspa/data/sw.js.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { minifySync } from "vite";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { rolldown } = await import("rolldown");
const bundle = await rolldown({ input: path.join(pkg, "dist", "sw.js"), platform: "browser", logLevel: "warn", treeshake: { moduleSideEffects: false } });
try {
  const { output } = await bundle.generate({ format: "iife", codeSplitting: false });
  const code = output.find((o) => o.type === "chunk" && o.isEntry)?.code;
  if (!code) throw new Error("rolldown produced no entry chunk for the data worker");
  const min = minifySync("sw.js", code, { compress: true, mangle: true, codegen: { removeWhitespace: true }, sourcemap: false });
  if (min.errors?.length) throw new Error(`cannot minify the data worker: ${min.errors[0].message ?? min.errors[0]}`);
  writeFileSync(path.join(pkg, "dist", "sw.bundle.js"), min.code);
  console.log(`[build-sw] data worker: ${min.code.length} bytes`);
} finally {
  await bundle.close();
}
