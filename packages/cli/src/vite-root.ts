import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isNextProject } from "@inspa/core";
import { designHome } from "./next-root.js";

/** How long a process has to open its real server before a moved one is taken for it. */
const SIDE_PORT_MS = 30_000;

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
 * A design's dev server runs beside the original app's, and Inspa gives it a port of its own. The app can open a second
 * one on a port written in its code, which the original app holds; that one gets a free port here:
 * - A plugin's server (TanStack's devtools and react-router-devtools: 42069) ended the design's dev server, so nothing
 *   could be changed. Only one whose failure nobody listens for, where Node ends the process: a search for a free port
 *   still gets its answer. When it turns out to be the process's only server it was the app itself, and it fails after all.
 * - The one Vite sends updates over, when it runs inside the app's own server (24678) or the config names its port. The
 *   design's pages asked the original app's for updates, were refused, and kept showing what an undo had taken back. The
 *   pages learn the port from Vite's client file, so it is written there.
 */
const sidePorts = `const { Server } = require("net");
const { emit } = Server.prototype;
const moved = new WeakSet();
let main = false;
let updates;
Server.prototype.emit = function (event, error) {
  if (event === "listening" && !moved.has(this)) main = true;
  if (event !== "error" || !error || error.code !== "EADDRINUSE" || !error.port || moved.has(this)) return emit.apply(this, arguments);
  const heard = this.listeners("error");
  const vite = heard.some((f) => String(f).includes("WebSocket server error"));
  if (heard.length && !vite) return emit.apply(this, arguments);
  moved.add(this);
  if (vite) this.once("listening", () => { updates = this.address().port; });
  else setTimeout(() => { if (!main) throw error; }, ${SIDE_PORT_MS}).unref();
  this.listen(0, error.address);
  return true;
};
const { readFile } = fs.promises;
fs.promises.readFile = async (file, ...rest) => {
  const read = await readFile(file, ...rest);
  const client = updates && typeof read === "string" && /vite[\\\\/]dist[\\\\/]client[\\\\/]client\\.mjs$/.test(String(file));
  return client ? read.replaceAll("__HMR_PORT__", String(updates)) : read;
};
require("module").syncBuiltinESMExports();
`;

/**
 * A config can name a package's files by where they are (`path.resolve(__dirname, "node_modules/…")`): the styles webpack
 * may load, fonts to copy. A design has no packages of its own, so webpack refused every style and the page was only an
 * error. Such a path that is not in the design leads to the same one in the project. A folder with a dot in front is a
 * tool's own cache, and stays the design's.
 */
const packagePaths = (worktree: string, top: string) => `const mine = ${JSON.stringify(worktree + path.sep)};
for (const name of ["resolve", "join"]) {
  const plain = path[name];
  path[name] = (...parts) => {
    const at = plain(...parts);
    if (!at.startsWith(mine) || !/[\\\\/]node_modules[\\\\/][^.]/.test(at.slice(mine.length - 1)) || existsSync(at)) return at;
    const theirs = plain(top, at.slice(mine.length));
    return existsSync(theirs) ? theirs : at;
  };
}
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
  writeFileSync(file, preload(home.top) + sidePorts + packagePaths(home.worktree, home.top));
  const mine = `--require ${JSON.stringify(file)}`;
  const existing = env.NODE_OPTIONS?.trim();
  return { NODE_OPTIONS: existing ? `${existing} ${mine}` : mine };
}
