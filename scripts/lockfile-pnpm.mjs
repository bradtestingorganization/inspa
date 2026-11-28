#!/usr/bin/env node
// Keep pnpm-lock.yaml in step with package-lock.json (#8, pnpm workspace).
//
// docs/architecture.md moves the workspace to pnpm. Until the founder switches the commands in CLAUDE.md, npm stays
// the installer (`npm ci`, `npm install <dep> -w <package>`) and package-lock.json stays the source of truth.
// pnpm-lock.yaml is derived from it with `pnpm import`, so `pnpm install --frozen-lockfile` installs the same versions
// npm does, and the slice that makes pnpm the installer starts from a lockfile CI has already checked.
//
//   npm run lockfile:pnpm          regenerate pnpm-lock.yaml from package-lock.json
//   npm run lockfile:pnpm:check    fail if pnpm-lock.yaml is not what that would write (CI's `check` job runs it)
//
// `npm install` (any form: a new dependency, a version bump, re-running it after a lockfile conflict) also
// regenerates it from the root `postinstall` (`--postinstall`), so nobody needs to remember the command. `npm ci` and
// pnpm's own installs skip that step: they never change package-lock.json.
//
// The import runs in an empty temporary folder that holds only the manifests and package-lock.json: `pnpm import`
// prefers an existing node_modules over the lockfile, which would make the result depend on the machine. The pnpm
// version is PNPM_VERSION below, run through `npx`, so every machine writes the same file.
//
// package.json's `packageManager` names npm, not pnpm. Turborepo runs every task through the binary that field names,
// and CI, the release and compat runners and a contributor following the README have npm but no pnpm ("Unable to find
// package manager binary", PR #122's first CI run). Without the field turbo guesses from the lockfiles and, with
// pnpm-lock.yaml next to package-lock.json, stops at "Multiple package managers". It becomes `pnpm@<PNPM_VERSION>`,
// with pnpm installed in the workflows, in the same change that makes pnpm the installer.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const PNPM_LOCK = "pnpm-lock.yaml";

/** The pnpm that writes pnpm-lock.yaml. An exact version: another pnpm can write a different file. */
export const PNPM_VERSION = "10.34.9";

/** The `packages:` list of a pnpm-workspace.yaml (block form, one `- "glob"` per line). */
export function workspacePatterns(yaml) {
  const out = [];
  let inPackages = false;
  for (const line of yaml.split(/\r?\n/)) {
    if (/^packages:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (!inPackages) continue;
    const item = /^\s+-\s+(["']?)([^"'#]+?)\1\s*(?:#.*)?$/.exec(line);
    if (item) out.push(item[2]);
    else if (/^\S/.test(line)) inPackages = false;
  }
  return out;
}

/** Workspace folders (relative, `/`-separated) for globs of the form `dir/*` or `dir`, that hold a package.json. */
export function workspaceDirs(root, patterns) {
  const dirs = [];
  for (const pattern of patterns) {
    if (pattern.endsWith("/*")) {
      const parent = pattern.slice(0, -2);
      if (parent.includes("*")) throw new Error(`workspace glob ${JSON.stringify(pattern)}: only "dir/*" and "dir" are supported`);
      let names = [];
      try {
        names = readdirSync(join(root, parent), { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => e.name)
          .sort();
      } catch {
        // A glob whose folder doesn't exist matches nothing, as in npm and pnpm.
      }
      for (const name of names) if (existsSync(join(root, parent, name, "package.json"))) dirs.push(`${parent}/${name}`);
    } else if (pattern.includes("*")) {
      throw new Error(`workspace glob ${JSON.stringify(pattern)}: only "dir/*" and "dir" are supported`);
    } else if (existsSync(join(root, pattern, "package.json"))) {
      dirs.push(pattern);
    }
  }
  return dirs;
}

/** Problems with the two workspace definitions: npm reads package.json `workspaces`, pnpm reads pnpm-workspace.yaml. */
export function workspaceDrift(manifest, yaml) {
  const npm = manifest?.workspaces ?? [];
  const pnpm = workspacePatterns(yaml);
  return JSON.stringify(npm) === JSON.stringify(pnpm)
    ? []
    : [`package.json "workspaces" ${JSON.stringify(npm)} and pnpm-workspace.yaml "packages" ${JSON.stringify(pnpm)} must list the same globs`];
}

/** The files `pnpm import` reads: the root manifests, package-lock.json and every workspace package.json. */
export function importInputs(root) {
  const yaml = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8");
  const dirs = workspaceDirs(root, workspacePatterns(yaml));
  return ["package.json", "pnpm-workspace.yaml", "package-lock.json", ...dirs.map((d) => `${d}/package.json`)];
}

/**
 * The environment for the pnpm child. `npm run` exports its config as npm_config_* variables, and pnpm reads those
 * as its own settings (npm's `legacy-peer-deps` from .npmrc, the user agent, the npm-specific cache): drop them all.
 */
export function pnpmEnv(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!/^npm_/i.test(k)) out[k] = v;
  out.COREPACK_ENABLE_STRICT = "0";
  return out;
}

/** What pnpm-lock.yaml should hold: `pnpm import` of package-lock.json, run in a clean temporary copy. */
export function generate(root = ROOT, { run = spawnSync, version = PNPM_VERSION } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "inspa-pnpm-import-"));
  try {
    for (const file of importInputs(root)) {
      mkdirSync(dirname(join(tmp, file)), { recursive: true });
      copyFileSync(join(root, file), join(tmp, file));
    }
    const r = run("npx", ["--yes", `pnpm@${version}`, "import"], {
      cwd: tmp,
      env: pnpmEnv(process.env),
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    if (r.error || r.status !== 0) {
      const detail = r.error ? r.error.message : `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
      throw new Error(`pnpm@${version} import failed${detail ? `:\n${detail}` : ""}`);
    }
    return readFileSync(join(tmp, PNPM_LOCK), "utf8");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The first line where two texts differ (1-based), or 0 when they are equal. */
export function firstDifference(a, b) {
  if (a === b) return 0;
  const al = a.split("\n");
  const bl = b.split("\n");
  for (let i = 0; i < Math.max(al.length, bl.length); i++) if (al[i] !== bl[i]) return i + 1;
  return 0;
}

function checkWorkspaces() {
  const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const drift = workspaceDrift(manifest, readFileSync(join(ROOT, "pnpm-workspace.yaml"), "utf8"));
  if (drift.length) throw new Error(drift.join("\n"));
}

function main(argv) {
  const lockPath = join(ROOT, PNPM_LOCK);

  if (argv.includes("--postinstall")) {
    // Only `npm install` can change package-lock.json; `npm ci` and pnpm's installs leave the lockfiles alone.
    if (process.env.npm_command !== "install" || !/^npm\//.test(process.env.npm_config_user_agent ?? "")) return;
    try {
      checkWorkspaces();
      const next = generate();
      const current = existsSync(lockPath) ? readFileSync(lockPath, "utf8") : null;
      if (next === current) console.log(`${PNPM_LOCK}: up to date with package-lock.json`);
      else {
        writeFileSync(lockPath, next);
        console.log(`${PNPM_LOCK}: regenerated from package-lock.json`);
      }
    } catch (e) {
      // Never fail an install over it (offline, say): CI's lockfile:pnpm:check catches a stale file.
      console.warn(`${PNPM_LOCK}: not regenerated (${e.message.split("\n")[0]}). Run \`npm run lockfile:pnpm\` before you commit.`);
    }
    return;
  }

  checkWorkspaces();
  const next = generate();
  if (argv.includes("--check")) {
    const current = existsSync(lockPath) ? readFileSync(lockPath, "utf8") : "";
    const line = firstDifference(current, next);
    if (line) {
      console.error(`${PNPM_LOCK} is not what \`pnpm import\` makes of package-lock.json (first difference at line ${line}).`);
      console.error("Run `npm run lockfile:pnpm` (or `npm install`, which runs it) and commit pnpm-lock.yaml.");
      process.exit(1);
    }
    console.log(`${PNPM_LOCK}: up to date with package-lock.json`);
    return;
  }
  writeFileSync(lockPath, next);
  console.log(`${PNPM_LOCK}: written from package-lock.json`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
