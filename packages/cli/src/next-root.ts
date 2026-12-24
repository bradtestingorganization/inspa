import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { SCRATCH_DIR } from "@inspa/core";

/** For a folder inside a design's worktree: that worktree, the user's project, and the top of its repository (in a monorepo the packages can be there). */
export function designHome(dir: string): { worktree: string; project: string; top: string } | undefined {
  const at = path.resolve(dir).split(path.sep);
  const i = at.findIndex((part, n) => part === ".inspa" && at[n + 1] === "worktrees");
  if (i < 0) return undefined;
  const worktree = at.slice(0, i + (at[i + 2] === "designs" ? 4 : 3)).join(path.sep);
  const project = at.slice(0, i).join(path.sep);
  let top = project;
  while (!existsSync(path.join(top, ".git"))) {
    const up = path.dirname(top);
    if (up === top) return { worktree, project, top: project };
    top = up;
  }
  return { worktree, project, top };
}

/**
 * A design has no packages of its own: Node finds the project's by walking up. Next.js on Turbopack looks no higher than
 * the worktree's own folder, and answers every page with an error, unless it is told that the project is the root.
 *
 * shortcut: an app whose next.config sets `turbopack.root` itself keeps its own; read the config if one turns up.
 */
export function nextRootEnv(dir: string): Record<string, string> {
  const home = designHome(dir);
  return home ? { NEXT_PRIVATE_OUTPUT_TRACE_ROOT: home.top } : {};
}

/** What `next dev` takes for "a coding agent runs me" (its detect-agent). It then writes AGENTS.md and CLAUDE.md into the app. */
const AGENT_MARKS = [
  "AI_AGENT",
  "ANTIGRAVITY_AGENT",
  "AUGMENT_AGENT",
  "CLAUDECODE",
  "CLAUDE_CODE",
  "CODEX_CI",
  "CODEX_SANDBOX",
  "CODEX_THREAD_ID",
  "COPILOT_ALLOW_ALL",
  "CURSOR_AGENT",
  "CURSOR_EXTENSION_HOST_ROLE",
  "CURSOR_TRACE_ID",
  "GEMINI_CLI",
  "OPENCODE_CLIENT",
  "REPL_ID",
];

/**
 * `next dev` saves prerender-manifest.json without waiting for its last save. The canvas opens many pages at once, two
 * saves mix, and every page answers "Internal Server Error" until `.next` is deleted. This saves it in one go, and beside
 * the file first, so that a page that reads it meanwhile never finds half of it. (A server Inspa did not start:
 * proxy/next-manifest.ts.)
 */
const SAVE_MANIFEST_WHOLE = `import fs from "node:fs";
const save = fs.promises.writeFile;
fs.promises.writeFile = async (file, ...rest) => {
  if (!String(file).endsWith("prerender-manifest.json")) return save(file, ...rest);
  try {
    fs.writeFileSync(file + ".inspa", ...rest);
    fs.renameSync(file + ".inspa", file);
  } catch {
    fs.writeFileSync(file, ...rest);
  }
};`;

/**
 * Shows Next.js's file watcher an empty, quiet `.inspa` folder. Tailwind CSS 4 has it watch every folder of the app, that
 * one too, so each file Inspa keeps there built the app again: dozens of times while a design's own app started in it.
 */
const quietFolder = (dir: string) => `import fs from "node:fs";
import { EventEmitter } from "node:events";
import path from "node:path";
const own = ${JSON.stringify(path.join(path.resolve(dir), SCRATCH_DIR))};
const inside = (p) => typeof p === "string" && (p === own || p.startsWith(own + path.sep));
const { readdir, watch } = fs;
fs.readdir = (p, ...rest) => (inside(p) ? process.nextTick(rest.at(-1), null, []) : readdir(p, ...rest));
fs.watch = (p, ...rest) => (inside(p) ? Object.assign(new EventEmitter(), { close() {}, ref() {}, unref() {} }) : watch(p, ...rest));`;

/** Loads the above into `next dev`. */
function nextLoadEnv(dir: string, env: NodeJS.ProcessEnv): Record<string, string> {
  try {
    createRequire(path.join(path.resolve(dir), "package.json")).resolve("next/package.json");
  } catch {
    return {}; // no Next.js here
  }
  // `next dev` hands its server only the last --import, so this one loads the others too. A package's name can't be loaded
  // from here: a setting of the app's own that uses one is left as it is.
  const others = [...(env.NODE_OPTIONS ?? "").matchAll(/--import[= ]"?([^\s"]+)/g)].map((m) => m[1]!);
  if (others.some((url) => !/^(file|data):/.test(url))) return {};
  const module = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
  const own = [quietFolder(dir), SAVE_MANIFEST_WHOLE].map(module);
  const source = [...others, ...own].map((url) => `import ${JSON.stringify(url)};`).join("\n");
  return { NODE_OPTIONS: [env.NODE_OPTIONS, `--import=${module(source)}`].filter(Boolean).join(" ") };
}

/** What a dev server Inspa starts in `dir` gets on top of `env`: its package root, whole manifests, a quiet `.inspa`, and no sign of the agent Inspa was opened from. */
export function nextEnv(dir: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return {
    ...Object.fromEntries(AGENT_MARKS.filter((name) => env[name]).map((name) => [name, ""])),
    ...nextRootEnv(dir),
    ...nextLoadEnv(dir, env),
  };
}
