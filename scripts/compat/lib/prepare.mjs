// Get a fixture ready to run: a throwaway working copy with its dependencies installed.
//
// - `install: "lockfile"` (a fixture outside the npm workspaces): the copy lives in the harness
//   cache, outside the repo, in a folder named after the fixture and a hash of its lockfile. `npm ci`
//   runs there once; later runs replace the sources and keep node_modules. Outside the repo because
//   bundlers look upwards: inside it a fixture would find the monorepo's node_modules and lockfile.
// - `install: "workspace"` (examples/ledgerly): a copy next to the app, like the e2e specs make, so
//   it resolves the workspace's node_modules. Nothing is installed.
//
// One run at a time per cache folder (`acquireLock`): a dev server plus a browser per fixture is what
// an 8 GB CI runner can take. Waiters are served in the order they came, so a long series of runs
// (the scheduled matrix) cannot keep a single run (an e2e spec of the merge train) waiting.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PRODUCT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const FIXTURES = join(PRODUCT, "scripts", "compat", "test", "fixtures");
/** Never copied into a working copy: installs, build output, Inspa's scratch state. */
export const COPY_SKIP = new Set(["node_modules", "dist", "build", ".next", ".turbo", ".vite", ".react-router", ".cache", ".inspa", ".git"]);
const STAMP = ".compat-install.json";

export function cacheRoot(env = process.env) {
  return env.INSPA_COMPAT_CACHE || join(homedir(), ".cache", "inspa-compat");
}

/** The cache folder's name for a fixture: reinstall when the lockfile, Node's major or the platform changes. */
export function cacheKey(name, lockfileText, runtime = { node: process.versions.node, platform: process.platform, arch: process.arch }) {
  const hash = createHash("sha256")
    .update(lockfileText)
    .update(`\nnode ${runtime.node.split(".")[0]} ${runtime.platform} ${runtime.arch}`)
    .digest("hex")
    .slice(0, 12);
  return `${name}-${hash}`;
}

/** Env for npm and the app in a working copy: nothing `npm run` injected about this monorepo. */
export function cleanEnv(extra = {}, base = process.env) {
  const env = { ...base, ...extra };
  for (const k of Object.keys(env)) {
    const l = k.toLowerCase();
    if (
      l.startsWith("npm_package_") ||
      l.startsWith("npm_lifecycle_") ||
      l === "npm_config_local_prefix" ||
      l.startsWith("npm_config_workspace") ||
      l === "npm_config_include_workspace_root" ||
      k === "INIT_CWD"
    )
      delete env[k];
  }
  return env;
}

function git(cwd, ...args) {
  const r = spawnSync("git", ["-c", "user.name=compat", "-c", "user.email=compat@example.com", ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${r.stderr}`);
}

/** Make `dir` its own git repo with one commit: Inspa diffs edits against it. node_modules stays out. */
export function gitBaseline(dir) {
  rmSync(join(dir, ".git"), { recursive: true, force: true });
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, ".git", "info", "exclude"), `node_modules/\n${STAMP}\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "compat baseline", "--no-gpg-sign", "--allow-empty");
}

/** Workspace package name → folder, for `link`. */
export function workspacePackages(product = PRODUCT) {
  const out = new Map();
  for (const entry of readdirSync(join(product, "packages"), { withFileTypes: true })) {
    const file = join(product, "packages", entry.name, "package.json");
    if (entry.isDirectory() && existsSync(file)) out.set(JSON.parse(readFileSync(file, "utf8")).name, join(product, "packages", entry.name));
  }
  return out;
}

/** Where a dependency of the package in `from` is installed in this repo: its own node_modules, then the ones above it. */
function installedDependency(from, dep) {
  for (let dir = from; ; dir = dirname(dir)) {
    const at = join(dir, "node_modules", ...dep.split("/"));
    if (existsSync(join(at, "package.json"))) return at;
    if (dirname(dir) === dir) return null;
  }
}

// A package's `files` as `copy` reads them (#1699): the entries to copy, and a test for what the negated
// entries leave out. An entry is a file or folder of the package (`dist`). A negated entry is either
// `!<folder>/**/*<suffix>` (`!dist/**/*.map`: every file below that folder whose name ends so) or `!<path>`
// (that file or folder). These are the forms this repo's packages use. Any other pattern throws: copying
// more or less than `npm publish` would is how a fixture ends up testing a package nobody can install.
export function publishedFiles(files = ["dist"], where = "files") {
  const include = [];
  const rules = [];
  for (const raw of files) {
    const negated = raw.startsWith("!");
    const entry = (negated ? raw.slice(1) : raw).replace(/^\.\//, "").replace(/\/+$/, "");
    const suffix = /^((?:[^*?[\]{}!]+\/)?)\*\*\/\*([^*?[\]{}!/]+)$/.exec(entry);
    if (negated && suffix) {
      rules.push((rel) => rel.startsWith(suffix[1]) && rel.endsWith(suffix[2]));
    } else if (!entry || /[*?[\]{}!]/.test(entry) || entry.split("/").includes("..") || entry.startsWith("/")) {
      throw new Error(`${where}: the "files" entry "${raw}" is a pattern this harness does not read (it reads paths, "!path" and "!folder/**/*.ext")`);
    } else if (negated) {
      rules.push((rel) => rel === entry || rel.startsWith(`${entry}/`));
    } else include.push(entry);
  }
  return { include, excluded: (rel) => rules.some((rule) => rule(rel)) };
}

/**
 * Apply one mode to a working copy: copy its `files` over the app's (a config with or without the
 * plugin) and put the built workspace packages it names into node_modules.
 * - `link`: a symlink to the package folder. Its dependencies resolve from this repo.
 * - `copy`: what a registry install leaves. A real folder with the package's package.json and its
 *   `files` (the built output), the same for each workspace package it depends on, and a symlink to
 *   this repo's install of each other dependency the app does not have itself. Next needs this:
 *   it compiles a package whose real path is outside node_modules as app code, and a symlinked
 *   `@inspa/next` then fails to load in the page.
 */
export function applyMode(workDir, modeSpec, packages = workspacePackages()) {
  for (const [to, from] of Object.entries(modeSpec.files)) {
    if (!existsSync(join(workDir, from))) throw new Error(`modes.${modeSpec.mode}.files: "${from}" is not in the fixture`);
    mkdirSync(dirname(join(workDir, to)), { recursive: true });
    cpSync(join(workDir, from), join(workDir, to));
  }
  const slot = (name) => join(workDir, "node_modules", ...name.split("/"));
  const workspace = (key, name) => {
    const target = packages.get(name);
    if (!target) throw new Error(`modes.${modeSpec.mode}.${key}: "${name}" is not a package of this repo (have: ${[...packages.keys()].join(", ")})`);
    rmSync(slot(name), { recursive: true, force: true });
    mkdirSync(dirname(slot(name)), { recursive: true });
    return target;
  };
  for (const name of modeSpec.link) symlinkSync(workspace("link", name), slot(name), "junction");
  const copied = new Set();
  const copy = (name) => {
    if (copied.has(name)) return;
    copied.add(name);
    const target = workspace("copy", name);
    const pkg = JSON.parse(readFileSync(join(target, "package.json"), "utf8"));
    const { include, excluded } = publishedFiles(pkg.files, `modes.${modeSpec.mode}.copy: "${name}"`);
    mkdirSync(slot(name));
    cpSync(join(target, "package.json"), join(slot(name), "package.json"));
    for (const entry of include) {
      if (!existsSync(join(target, entry)))
        throw new Error(`modes.${modeSpec.mode}.copy: "${name}" has no ${entry}/ (run \`npm run build\` in product/ first)`);
      cpSync(join(target, entry), join(slot(name), entry), { recursive: true, filter: (src) => !excluded(relative(target, src).split("\\").join("/")) });
    }
    for (const dep of Object.keys(pkg.dependencies ?? {})) {
      if (packages.has(dep)) copy(dep);
      else if (!existsSync(slot(dep))) {
        const installed = installedDependency(target, dep);
        if (!installed)
          throw new Error(`modes.${modeSpec.mode}.copy: "${dep}", a dependency of "${name}", is not installed in this repo (run \`npm ci\` in product/)`);
        mkdirSync(dirname(slot(dep)), { recursive: true });
        symlinkSync(installed, slot(dep), "junction");
      }
    }
  };
  for (const name of modeSpec.copy ?? []) copy(name);
}

/** Remove what `applyMode` put into node_modules, so the cached install is the lockfile's again. */
export function unlinkMode(workDir, modeSpec, packages = workspacePackages()) {
  const slot = (name) => join(workDir, "node_modules", ...name.split("/"));
  for (const name of modeSpec.link) rmSync(slot(name), { recursive: true, force: true });
  const seen = new Set();
  const remove = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    let dependencies = {};
    try {
      dependencies = JSON.parse(readFileSync(join(slot(name), "package.json"), "utf8")).dependencies ?? {};
    } catch {
      /* not there (the run stopped before it was copied) */
    }
    rmSync(slot(name), { recursive: true, force: true });
    for (const dep of Object.keys(dependencies)) {
      if (packages.has(dep)) remove(dep);
      // Only the links applyMode made: a dependency the app installed itself is a real folder.
      else if (lstatSync(slot(dep), { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(slot(dep), { force: true });
    }
  };
  for (const name of modeSpec.copy ?? []) remove(name);
}

/**
 * The working copy of a lockfile fixture, installed. Returns `{ workDir, installMs, installCached }`.
 * `npm ci` runs only when the cache folder has no stamp for this lockfile.
 */
export function prepareLockfileFixture(fixtureDir, name, { root = cacheRoot(), log = () => {}, npm = process.platform === "win32" ? "npm.cmd" : "npm" } = {}) {
  const lockFile = join(fixtureDir, "package-lock.json");
  if (!existsSync(join(fixtureDir, "package.json")) || !existsSync(lockFile))
    throw new Error(
      `${fixtureDir} needs its own package.json and package-lock.json (fixtures are not npm workspaces; run \`npm install --package-lock-only\` in it)`,
    );
  const key = cacheKey(name, readFileSync(lockFile, "utf8"));
  const workDir = join(root, key);
  mkdirSync(workDir, { recursive: true });
  // An older lockfile's install of the same fixture is dead weight on a small disk.
  for (const entry of readdirSync(root))
    if (entry !== key && entry.startsWith(`${name}-`) && /^[0-9a-f]{12}$/.test(entry.slice(name.length + 1)))
      rmSync(join(root, entry), { recursive: true, force: true });
  // Fresh sources every run (the last run edited them); node_modules and the stamp stay.
  for (const entry of readdirSync(workDir)) if (entry !== "node_modules" && entry !== STAMP) rmSync(join(workDir, entry), { recursive: true, force: true });
  cpSync(fixtureDir, workDir, { recursive: true, filter: (src) => !COPY_SKIP.has(basename(src)) || src === fixtureDir });

  const stampFile = join(workDir, STAMP);
  let installMs = 0;
  const installCached = existsSync(stampFile) && existsSync(join(workDir, "node_modules"));
  if (!installCached) {
    log(`installing ${name} (npm ci) in ${workDir}`);
    const t0 = Date.now();
    // npm.cmd starts only through a shell on Windows (Node refuses .cmd/.bat without one: EINVAL); the args have no spaces.
    const r = spawnSync(npm, ["ci", "--no-audit", "--no-fund"], {
      cwd: workDir,
      env: cleanEnv(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    });
    installMs = Date.now() - t0;
    if (r.status !== 0) throw new Error(`npm ci failed in ${workDir} (exit ${r.status}):\n${`${r.stdout ?? ""}${r.stderr ?? ""}`.slice(-2000)}`);
    mkdirSync(join(workDir, "node_modules"), { recursive: true }); // a fixture with no dependencies gets none from npm
    writeFileSync(stampFile, `${JSON.stringify({ key, installedAt: new Date().toISOString(), installMs }, null, 2)}\n`);
  }
  return { workDir, installMs, installCached };
}

/** A copy of a workspace app next to it (examples/.e2e-compat-*, gitignored and skipped by vitest). Nothing to install. */
export function prepareWorkspaceFixture(fixtureDir) {
  const workDir = mkdtempSync(join(dirname(fixtureDir), ".e2e-compat-"));
  cpSync(fixtureDir, workDir, { recursive: true, filter: (src) => !COPY_SKIP.has(basename(src)) || src === fixtureDir });
  return { workDir, installMs: 0, installCached: true };
}

/** "lockfile" when the folder brings its own lockfile, else "workspace". */
export function installKind(fixtureDir, manifest) {
  return manifest?.install ?? (existsSync(join(fixtureDir, "package-lock.json")) ? "lockfile" : "workspace");
}

/** Find the fixture folder for a CLI argument: a path (from the cwd or from product/), or a name under test/fixtures/. */
export function resolveFixture(arg, { cwd = process.cwd(), product = PRODUCT, fixtures = FIXTURES } = {}) {
  for (const dir of [resolve(cwd, arg), resolve(product, arg), resolve(fixtures, arg)]) if (existsSync(join(dir, "package.json"))) return dir;
  throw new Error(`no fixture at "${arg}" (tried ${cwd}, ${product} and ${fixtures}; a fixture is a folder with a package.json)`);
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
};

/** How old a waiter's place in the queue may get before it counts as left behind (a reused pid). */
const QUEUE_ENTRY_MAX_AGE_MS = 3 * 60 * 60_000;

/**
 * Take the run lock of a cache folder, waiting while another harness run holds it. A lock whose
 * process is gone is taken over. Returns the function that releases it.
 *
 * Fair: a waiter takes a place in `run.lock.queue/` (a file named by the time it came) and may take
 * the lock only when no live waiter came before it. Without that, a process that releases the lock
 * and asks again at once (the matrix's next cell) always beats one that looks every `pollMs`.
 */
export async function acquireLock({ root = cacheRoot(), waitMs = 45 * 60_000, pollMs = 5000, log = () => {}, isAlive = alive } = {}) {
  mkdirSync(root, { recursive: true });
  const file = join(root, "run.lock");
  const queue = join(root, "run.lock.queue");
  mkdirSync(queue, { recursive: true });
  const me = `${String(Date.now()).padStart(15, "0")}-${String(process.pid).padStart(10, "0")}-${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(join(queue, me), String(process.pid));
  const leave = () => rmSync(join(queue, me), { force: true });
  process.once("exit", leave);
  const done = () => {
    leave();
    process.off("exit", leave);
  };
  /** Live waiters that came before this one; left-behind entries are removed on the way. */
  const ahead = () =>
    readdirSync(queue)
      .filter((name) => name < me)
      .filter((name) => {
        const pid = Number(name.split("-")[1]);
        const age = Date.now() - Number(name.split("-")[0]);
        if (Number.isInteger(pid) && pid > 0 && isAlive(pid) && age < QUEUE_ENTRY_MAX_AGE_MS) return true;
        rmSync(join(queue, name), { force: true });
        return false;
      });
  const deadline = Date.now() + waitMs;
  let told = false;
  try {
    for (;;) {
      const before = ahead();
      if (before.length === 0) {
        try {
          writeFileSync(file, JSON.stringify({ pid: process.pid, since: new Date().toISOString() }), { flag: "wx" });
          done();
          return () => rmSync(file, { force: true });
        } catch (err) {
          if (err.code !== "EEXIST") throw err;
        }
      }
      let holder = null;
      try {
        holder = JSON.parse(readFileSync(file, "utf8")).pid;
      } catch {
        /* being written, gone, or garbage: treated as stale below */
      }
      const lockStat = statSync(file, { throwIfNoEntry: false });
      if (lockStat) {
        // An unreadable lock younger than a few seconds is one another run is writing right now.
        const young = holder === null && Date.now() - lockStat.mtimeMs < 3000;
        if (!young && (!Number.isInteger(holder) || !isAlive(holder))) {
          rmSync(file, { force: true });
          continue;
        }
        if (young) {
          await new Promise((r) => setTimeout(r, 200));
          continue;
        }
      }
      const who = holder ?? `pid ${before[0]?.split("-")[1].replace(/^0+/, "")}, waiting before this one`;
      if (Date.now() >= deadline)
        throw new Error(
          `another compat run (${Number.isInteger(holder) ? `pid ${holder}` : who}) still holds ${file} after ${Math.round(waitMs / 60_000)} min`,
        );
      if (!told) log(`waiting for the compat run of ${Number.isInteger(holder) ? `pid ${holder}` : who} to finish (one fixture at a time)`);
      told = true;
      await new Promise((r) => setTimeout(r, pollMs));
    }
  } finally {
    done();
  }
}

/**
 * The process groups a harness run starts (`inspa`, a dev server) are written down in the folder
 * `INSPA_COMPAT_GROUPS` names, when it is set (matrix.mjs sets it), so that whoever started the run
 * can stop them even when the run itself is killed before its own clean-up.
 */
export function registerGroup(pid, env = process.env) {
  if (!env.INSPA_COMPAT_GROUPS || !Number.isInteger(pid)) return;
  try {
    mkdirSync(env.INSPA_COMPAT_GROUPS, { recursive: true });
    writeFileSync(join(env.INSPA_COMPAT_GROUPS, String(pid)), String(process.pid));
  } catch {
    /* best effort: the run's own clean-up still stops the group */
  }
}

export function unregisterGroup(pid, env = process.env) {
  if (!env.INSPA_COMPAT_GROUPS || !Number.isInteger(pid)) return;
  rmSync(join(env.INSPA_COMPAT_GROUPS, String(pid)), { force: true });
}

/** SIGKILL every process group written down in `dir` and forget it. Returns the group ids it found. */
export function killRegisteredGroups(dir) {
  if (!dir || !existsSync(dir)) return [];
  const found = [];
  for (const name of readdirSync(dir)) {
    const pid = Number(name);
    if (Number.isInteger(pid) && pid > 1) {
      found.push(pid);
      try {
        process.kill(process.platform === "win32" ? pid : -pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
    rmSync(join(dir, name), { force: true });
  }
  return found;
}
