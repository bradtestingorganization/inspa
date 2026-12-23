import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isNextProject } from "@inspa/core";
import { designHome } from "./next-root.js";

/**
 * Vite serves files only from its workspace root, which for a design is the worktree, while the packages are in the
 * project above it: their fonts were refused, and TanStack Start (its server is loaded through Vite) showed only an error.
 * There is no setting for it outside the app's own config, so this preload answers Vite's search for that root, and
 * nothing else: the project's top is the workspace. An app that sets `server.fs.allow` itself keeps its own.
 */
const preload = (top: string) => `const fs = require("fs");
const path = require("path");
const top = ${JSON.stringify(top)};
const names = new Set(["pnpm-workspace.yaml", "lerna.json", "package.json", "deno.json", "deno.jsonc"]);
const asked = (file) => {
  if (typeof file !== "string" || !names.has(path.basename(file))) return false;
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 12;
  const { stack } = new Error();
  Error.stackTraceLimit = limit;
  return String(stack).includes("searchForWorkspaceRoot");
};
const isTop = (file) => path.resolve(file) === path.join(top, "pnpm-workspace.yaml");
const { existsSync, accessSync } = fs;
fs.existsSync = (file) => (asked(file) ? isTop(file) : existsSync(file));
fs.accessSync = (file, mode) => {
  if (asked(file)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  return accessSync(file, mode);
};
require("module").syncBuiltinESMExports();
`;

/**
 * `NODE_OPTIONS` for the dev server of a design's app in `dir`, or nothing. An existing NODE_OPTIONS is kept. A Next app
 * gets none: it has no Vite, and Next hands two `--require`s (sample-data's is the other) to its server as one file name.
 */
export function viteRootEnv(dir: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const home = designHome(dir);
  // Inspa makes this folder in every design, and it ignores itself.
  const modules = path.join(path.resolve(dir), "node_modules");
  if (!home || !existsSync(modules) || isNextProject(dir)) return {};
  const file = path.join(modules, ".inspa-vite-root.cjs");
  writeFileSync(file, preload(home.top));
  const mine = `--require ${JSON.stringify(file)}`;
  const existing = env.NODE_OPTIONS?.trim();
  return { NODE_OPTIONS: existing ? `${existing} ${mine}` : mine };
}
