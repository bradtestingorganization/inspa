/**
 * Try it on a sample app (ON-5, #1393/#1640): where the sample's template is on this computer, and the person's own
 * copy of it, which they can edit.
 *
 * The template:
 * - the desktop app: the bundle's `sample/` folder, which the shell names in `INSPA_DESKTOP_SAMPLE` (#1396). Its
 *   `sample.json` is `{ name, template, ... }`; `template` is the folder beside it with the source (no
 *   node_modules: founder's option b on #1396, the run dependencies are installed on first use).
 * - a repo build: `examples/ledgerly`, found from this package's own place in the monorepo (`packages/cli`).
 *
 * The copy goes into the projects folder (`projectsRoot()`, `INSPA_PROJECTS_DIR`), as `ledgerly` (or `ledgerly-2`
 * when a folder of that name that is not the sample is already there). It is made once and reused while it exists:
 * a marker in its `.git` folder says it is the sample copy. It leaves out node_modules, `.inspa`, build output and
 * the repo-only build-plugin script; its package.json pins `@inspa/vite-plugin` to this inspa (`^<version>`, as the
 * starter does) and drops the hooks that build the plugin from the repo's source, so the copy installs and runs
 * without the monorepo. It is a git repo with one commit, like a new project (starter.ts), so sessions, undo and
 * the git preflight work on it. Its packages are installed by the launcher's install step when it is opened.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { commitNewRepo, freeFolder, projectSlug } from "./starter.js";

/** The env var the desktop shell sets to the bundle's sample folder (apps/desktop/src-tauri/src/launcher.rs). */
export const DESKTOP_SAMPLE_ENV = "INSPA_DESKTOP_SAMPLE";

/** The sample's name when nothing names it. */
export const SAMPLE_NAME = "Ledgerly";

/** What the copy marks itself with, inside its `.git` folder (never committed, never in the way). */
export const SAMPLE_MARKER = "inspa-sample";

/** Top-level names never copied, wherever they are in the template. */
const SKIP_NAMES = new Set(["node_modules", ".inspa", "dist", ".turbo", ".build-stamp", ".build-lock", ".git"]);

/** Files of examples/ledgerly that only work inside the monorepo: they build the plugin from its source. */
const REPO_ONLY = new Set(["scripts/build-plugin.mjs", "scripts/build-plugin.test.ts"]);

/** The package.json scripts that run the repo-only plugin build (predev, prebuild, pretypecheck). */
const isRepoHook = (name: string, script: unknown) => /^pre/.test(name) && typeof script === "string" && script.includes("build-plugin.mjs");

export interface SampleTemplate {
  /** What the launcher calls it: "Ledgerly". */
  name: string;
  /** The template's folder (read only: never opened, only copied). */
  dir: string;
}

/** This package's folder, `packages/cli`, from both `src/launcher` (tests) and `dist/launcher` (built). */
const CLI_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** `examples/ledgerly` when this CLI runs from the inspa monorepo (`<root>/packages/cli`), else undefined. */
export function repoTemplate(cliDir: string = CLI_DIR): string | undefined {
  if (path.basename(path.dirname(cliDir)) !== "packages") return undefined;
  const dir = path.join(cliDir, "..", "..", "examples", "ledgerly");
  return isFile(path.join(dir, "package.json")) ? path.resolve(dir) : undefined;
}

/** The desktop bundle's template, from `<sample>/sample.json`, or undefined. */
export function desktopTemplate(env: NodeJS.ProcessEnv = process.env): SampleTemplate | undefined {
  const root = env[DESKTOP_SAMPLE_ENV]?.trim();
  if (!root || !path.isAbsolute(root)) return undefined;
  let manifest: { name?: unknown; template?: unknown };
  try {
    manifest = JSON.parse(readFileSync(path.join(root, "sample.json"), "utf8")) as typeof manifest;
  } catch {
    return undefined;
  }
  if (typeof manifest.template !== "string" || !manifest.template) return undefined;
  const dir = path.resolve(root, manifest.template);
  // The template is a folder inside the sample folder, never somewhere else.
  if (path.relative(path.resolve(root), dir).startsWith("..") || !isFile(path.join(dir, "package.json"))) return undefined;
  const name = typeof manifest.name === "string" && manifest.name.trim() ? manifest.name.trim() : SAMPLE_NAME;
  return { name, dir };
}

export interface FindSampleOptions {
  env?: NodeJS.ProcessEnv;
  /** The monorepo's examples/ledgerly. Default {@link repoTemplate}; pass `null` for none. */
  repo?: string | null;
}

/** The sample's template on this computer: the desktop bundle's, else the repo's; null when there is none. */
export function findSample(opts: FindSampleOptions = {}): SampleTemplate | null {
  const desktop = desktopTemplate(opts.env ?? process.env);
  if (desktop) return desktop;
  const repo = opts.repo === undefined ? repoTemplate() : opts.repo;
  return repo && isFile(path.join(repo, "package.json")) ? { name: SAMPLE_NAME, dir: repo } : null;
}

/**
 * The copy's package.json: `@inspa/vite-plugin` pinned to `pluginVersion` (a devDependency, where the starter puts
 * it, unless the template lists it as a dependency) and no hook that builds the plugin from the repo.
 */
export function samplePackageJson(pkg: Record<string, unknown>, pluginVersion: string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...pkg };
  const scripts = { ...((pkg.scripts as Record<string, unknown> | undefined) ?? {}) };
  for (const [name, script] of Object.entries(scripts)) if (isRepoHook(name, script)) delete scripts[name];
  out.scripts = scripts;
  const deps = { ...((pkg.dependencies as Record<string, string> | undefined) ?? {}) };
  const dev = { ...((pkg.devDependencies as Record<string, string> | undefined) ?? {}) };
  if ("@inspa/vite-plugin" in deps) deps["@inspa/vite-plugin"] = pluginVersion;
  else dev["@inspa/vite-plugin"] = pluginVersion;
  out.dependencies = deps;
  out.devDependencies = dev;
  return out;
}

/** The person's copy of the sample under `root` from an earlier call, if it is still there. */
export function existingCopy(root: string, name: string): string | undefined {
  const slug = projectSlug(name);
  for (let i = 1; i < 1000; i++) {
    const dir = path.join(root, i === 1 ? slug : `${slug}-${i}`);
    if (!existsSync(dir)) continue;
    if (isFile(path.join(dir, ".git", SAMPLE_MARKER)) && isFile(path.join(dir, "package.json"))) return dir;
  }
  return undefined;
}

export interface SampleCopy {
  path: string;
  name: string;
  /** True when this call made it, false when an earlier copy was reused. */
  created: boolean;
}

/**
 * The person's own copy of `template` under `root`: the one made earlier while it exists, else a new one, written
 * beside it under a temporary name and renamed into place once committed, so a failed copy never looks like a
 * finished one. Synchronous, so two requests at once can't both make a copy.
 */
export function ensureSampleCopy(template: SampleTemplate, root: string, pluginVersion: string): SampleCopy {
  const found = existingCopy(root, template.name);
  if (found) return { path: found, name: template.name, created: false };
  mkdirSync(root, { recursive: true });
  const dir = freeFolder(root, projectSlug(template.name));
  const temp = path.join(root, `.${path.basename(dir)}-${process.pid}-${Date.now()}.partial`);
  try {
    const src = path.resolve(template.dir);
    cpSync(src, temp, {
      recursive: true,
      filter: (from) => {
        const rel = path.relative(src, from).split(path.sep).join("/");
        if (rel === "") return true;
        if (rel.split("/").some((part) => SKIP_NAMES.has(part))) return false;
        if (REPO_ONLY.has(rel) || rel.endsWith(".tsbuildinfo")) return false;
        return true;
      },
    });
    const pkgFile = path.join(temp, "package.json");
    const pkg = JSON.parse(readFileSync(pkgFile, "utf8")) as Record<string, unknown>;
    writeFileSync(pkgFile, `${JSON.stringify(samplePackageJson(pkg, pluginVersion), null, 2)}\n`, "utf8");
    // The desktop template ships no .gitignore: keep installed packages and build output out of the copy's history.
    if (!existsSync(path.join(temp, ".gitignore"))) writeFileSync(path.join(temp, ".gitignore"), "node_modules/\ndist/\n", "utf8");
    commitNewRepo(temp, `Start ${template.name} with inspa`);
    writeFileSync(path.join(temp, ".git", SAMPLE_MARKER), `${template.name}\n`, "utf8");
    renameSync(temp, dir);
  } catch (e) {
    rmSync(temp, { recursive: true, force: true });
    throw e;
  }
  return { path: dir, name: template.name, created: true };
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}
