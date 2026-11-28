#!/usr/bin/env node
// Incremental `tsc` for the monorepo (#551): every typecheck and package build
// keeps its .tsbuildinfo under product/node_modules/.cache/tsc/ (git-ignored),
// so a second run only re-checks what changed instead of starting cold.
//
// Usage (from a workspace dir, or pass -p): node <root>/scripts/tsc-cached.mjs [-p tsconfig.json] [--noEmit]
//
// Build (emit) mode guard: plain `tsc --incremental` does not notice deleted
// outputs, so if the project's outDir is missing we drop its buildinfo first
// and the build runs cold. Without this, `rm -rf dist && npm run build` would
// "succeed" and emit nothing.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
let project = "tsconfig.json";
const pi = args.findIndex((a) => a === "-p" || a === "--project");
if (pi !== -1) {
  project = args[pi + 1];
  args.splice(pi, 2);
}
const configPath = path.resolve(process.cwd(), project);
const noEmit = args.includes("--noEmit") || readsNoEmit(configPath);

// One buildinfo per (tsconfig, mode): e.g. packages-core-tsconfig.build.tsbuildinfo
const key = path
  .relative(root, configPath)
  .replace(/\.json$/, "")
  .replace(/[\\/]/g, "-");
const cacheDir = path.join(root, "node_modules", ".cache", "tsc");
const buildInfo = path.join(cacheDir, `${key}.${noEmit ? "check" : "build"}.tsbuildinfo`);
mkdirSync(cacheDir, { recursive: true });

if (!noEmit) {
  const outDir = path.resolve(path.dirname(configPath), readCompilerOption(configPath, "outDir") ?? ".");
  if (!existsSync(outDir)) rmSync(buildInfo, { force: true });
}

const tsc = createRequire(path.join(root, "package.json")).resolve("typescript/bin/tsc");
const res = spawnSync(
  process.execPath,
  [tsc, "-p", configPath, "--incremental", "--tsBuildInfoFile", buildInfo, ...args],
  { stdio: "inherit" },
);
process.exit(res.status ?? 1);

function readConfig(file) {
  // tsconfig allows comments/trailing commas; ours are plain JSON, but be lenient.
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function readCompilerOption(file, name) {
  for (let f = file, depth = 0; f && depth < 5; depth++) {
    const cfg = readConfig(f);
    if (cfg.compilerOptions && name in cfg.compilerOptions) return cfg.compilerOptions[name];
    f = typeof cfg.extends === "string" ? path.resolve(path.dirname(f), cfg.extends) : null;
  }
  return undefined;
}

function readsNoEmit(file) {
  return readCompilerOption(file, "noEmit") === true;
}
