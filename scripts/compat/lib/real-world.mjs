// Real-world apps (#229): open-source apps, pinned to a commit, that the compat harness runs beside
// the synthetic fixtures. They are never vendored: `checkoutApp` fetches the pinned commit into the
// harness cache (INSPA_COMPAT_CACHE, lib/prepare.mjs cacheRoot), next to the fixtures' installs.
//
// scripts/compat/real-world.json lists them; `validateRealWorld` says what is wrong with it, and
// `coverage` which supported framework has no app yet.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cacheRoot, cleanEnv, PRODUCT } from "./prepare.mjs";
import { validateCanvas } from "./real-world-canvas.mjs";

export const REAL_WORLD_FILE = join(PRODUCT, "scripts", "compat", "real-world.json");
export const REAL_WORLD_SCHEMA_VERSION = 1;
/** The frameworks the master doc supports (Product features › MCP, agents and frameworks): every one needs an app. */
export const FRAMEWORKS = ["next-app", "next-pages", "vite-react", "react-router7", "tanstack-start", "astro-react", "html-css"];
/** Licences we may clone and run (SPDX ids). */
export const LICENCES = ["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD"];
export const PACKAGE_MANAGERS = ["npm", "yarn", "pnpm"];
const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const REPO_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ENV_KEY_RE = /^[A-Z_][A-Z0-9_]*$/;
const APP_KEYS = [
  "$comment",
  "name",
  "repo",
  "sha",
  "licence",
  "framework",
  "dir",
  "packageManager",
  "lockfile",
  "install",
  "setup",
  "dev",
  "env",
  "routes",
  "canvas",
  "inspaApp",
  "verified",
];
const STAMP = ".compat-checkout.json";
/** How a checkout is laid out; a checkout of an older layout is fetched again. 2: a monorepo app's folder alone, without the root's files. */
const CHECKOUT_LAYOUT = 2;

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isArgv = (v) => Array.isArray(v) && v.length > 0 && v.every((a) => typeof a === "string" && a.length > 0);
/** A folder inside the checkout: relative, forward slashes, no `..`. */
const isInnerPath = (v) => typeof v === "string" && v.length > 0 && !v.startsWith("/") && !v.includes("\\") && !v.split("/").includes("..");

/** Every problem with a parsed `real-world.json`, as readable lines; empty when it is valid. */
export function validateRealWorld(cfg) {
  const errors = [];
  if (!isObject(cfg)) return ["real-world.json must be a JSON object"];
  for (const key of Object.keys(cfg)) if (!["$comment", "schemaVersion", "apps"].includes(key)) errors.push(`real-world.json: unknown key "${key}"`);
  if (cfg.schemaVersion !== REAL_WORLD_SCHEMA_VERSION) errors.push(`schemaVersion must be ${REAL_WORLD_SCHEMA_VERSION}`);
  if (!Array.isArray(cfg.apps)) return [...errors, "apps must be a list"];
  const names = new Set();
  cfg.apps.forEach((app, i) => {
    const where = isObject(app) && typeof app.name === "string" ? `apps["${app.name}"]` : `apps[${i}]`;
    if (!isObject(app)) return void errors.push(`${where} must be an object`);
    for (const key of Object.keys(app)) if (!APP_KEYS.includes(key)) errors.push(`${where}: unknown key "${key}"`);
    if (typeof app.name !== "string" || !NAME_RE.test(app.name)) errors.push(`${where}.name must be lower-case letters, digits and "-"`);
    else if (names.has(app.name)) errors.push(`${where}.name is used twice`);
    else names.add(app.name);
    if (typeof app.repo !== "string" || !REPO_RE.test(app.repo)) errors.push(`${where}.repo must be https://github.com/<owner>/<repo>`);
    if (typeof app.sha !== "string" || !SHA_RE.test(app.sha))
      errors.push(`${where}.sha must be a full 40-character commit SHA (a branch or tag moves; the pin must not)`);
    if (!LICENCES.includes(app.licence)) errors.push(`${where}.licence must be one of ${LICENCES.join(", ")} (got ${JSON.stringify(app.licence)})`);
    if (!FRAMEWORKS.includes(app.framework)) errors.push(`${where}.framework must be one of ${FRAMEWORKS.join(", ")} (got ${JSON.stringify(app.framework)})`);
    if (app.dir !== undefined && !isInnerPath(app.dir)) errors.push(`${where}.dir must be a folder inside the repo (relative, no "..")`);
    if (!PACKAGE_MANAGERS.includes(app.packageManager)) errors.push(`${where}.packageManager must be one of ${PACKAGE_MANAGERS.join(", ")}`);
    if (app.lockfile !== null && !isInnerPath(app.lockfile))
      errors.push(`${where}.lockfile must be the lockfile's path in the repo, or null when the app has none (its install is then not reproducible)`);
    if (!isArgv(app.install)) errors.push(`${where}.install must be a command as a list of arguments, e.g. ["npm", "ci"]`);
    if (!isArgv(app.dev)) errors.push(`${where}.dev must be a command as a list of arguments, e.g. ["npm", "run", "dev"]`);
    if (app.setup !== undefined && !(Array.isArray(app.setup) && app.setup.every(isArgv)))
      errors.push(`${where}.setup must be a list of commands, each a list of arguments`);
    if (app.env !== undefined) {
      if (!isObject(app.env)) errors.push(`${where}.env must map variable names to values`);
      else
        for (const [k, v] of Object.entries(app.env))
          if (!ENV_KEY_RE.test(k) || typeof v !== "string") errors.push(`${where}.env["${k}"] must be an upper-case name with a string value`);
    }
    if (!Array.isArray(app.routes) || app.routes.length === 0 || !app.routes.every((r) => typeof r === "string" && r.startsWith("/")))
      errors.push(`${where}.routes must list the paths to open, each starting with "/"`);
    if (app.canvas !== undefined) errors.push(...validateCanvas(app.canvas, where));
    // A workspace with several apps: the folder (in the checkout) of the one the dev server runs, where Make it real
    // starts Inspa (from the root, Inspa would ask which app to open and, with no terminal, exit).
    if (app.inspaApp !== undefined && !isInnerPath(app.inspaApp)) errors.push(`${where}.inspaApp must be a folder inside the checkout (relative, no "..")`);
    if (typeof app.verified !== "boolean") errors.push(`${where}.verified must be true once the harness has run the app green at this sha, false until then`);
  });
  return errors;
}

/** Read and validate `real-world.json`. */
export function loadRealWorld(file = REAL_WORLD_FILE) {
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`${file} is not valid JSON: ${err.message}`, { cause: err });
  }
  const errors = validateRealWorld(cfg);
  if (errors.length) throw new Error(`${file} is invalid:\n${errors.map((e) => `  - ${e}`).join("\n")}`);
  return cfg;
}

/** Which apps cover each supported framework, and which frameworks have none. */
export function coverage(cfg) {
  const byFramework = Object.fromEntries(FRAMEWORKS.map((f) => [f, []]));
  for (const app of cfg.apps) byFramework[app.framework]?.push(app.name);
  return { byFramework, missing: FRAMEWORKS.filter((f) => byFramework[f].length === 0) };
}

/** The apps a `--real-world` list names (`*` matches anything; `all` is every app). An unknown name is an error. */
export function selectApps(cfg, list) {
  if (list.length === 1 && list[0] === "all") return [...cfg.apps];
  const picked = new Set();
  for (const pattern of list) {
    const re = new RegExp(
      `^${pattern
        .split("*")
        .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*")}$`,
    );
    const hits = cfg.apps.filter((a) => re.test(a.name));
    if (!hits.length) throw new Error(`--real-world: no app matches "${pattern}" (apps: ${cfg.apps.map((a) => a.name).join(", ")})`);
    for (const a of hits) picked.add(a.name);
  }
  return cfg.apps.filter((a) => picked.has(a.name));
}

/** Where an app's checkout lives: one folder per app and pinned commit, under the harness cache. */
export const checkoutDir = (app, root = cacheRoot()) => join(root, "real-world", `${app.name}-${app.sha.slice(0, 12)}`);

function runGit(cwd, args) {
  const r = spawnSync("git", ["-c", "advice.detachedHead=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: cleanEnv({ GIT_TERMINAL_PROMPT: "0" }),
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed (exit ${r.status}): ${`${r.stderr ?? ""}`.trim().slice(-1000)}`);
  return r.stdout.trim();
}

/**
 * The pinned commit of an app, checked out under the cache: a shallow fetch of exactly that commit
 * (no history, no other branches), sparse to the app's `dir` in a monorepo. Only that folder: not the
 * monorepo's root files either, since bundlers look upwards and would pick up its tsconfig.json or
 * lockfile, which someone who copies the example out never has. Cached by sha: a second call reuses
 * the checkout. An older pin's checkout of the same app is removed.
 * Returns `{ repoDir, appDir, cached, durationMs }`.
 */
export function checkoutApp(app, { root = cacheRoot(), log = () => {}, git = runGit } = {}) {
  const t0 = Date.now();
  const repoDir = checkoutDir(app, root);
  const appDir = app.dir ? join(repoDir, app.dir) : repoDir;
  const parent = join(root, "real-world");
  mkdirSync(parent, { recursive: true });
  const prefix = `${app.name}-`;
  for (const entry of readdirSync(parent))
    if (entry !== `${app.name}-${app.sha.slice(0, 12)}` && entry.startsWith(prefix) && /^[0-9a-f]{12}$/.test(entry.slice(prefix.length)))
      rmSync(join(parent, entry), { recursive: true, force: true });

  const stamp = join(repoDir, STAMP);
  try {
    const was = JSON.parse(readFileSync(stamp, "utf8"));
    if (was.sha === app.sha && was.layout === CHECKOUT_LAYOUT && existsSync(appDir)) return { repoDir, appDir, cached: true, durationMs: Date.now() - t0 };
  } catch {
    // no checkout yet, or a broken one
  }
  rmSync(repoDir, { recursive: true, force: true });
  mkdirSync(repoDir, { recursive: true });
  log(`fetching ${app.repo} at ${app.sha.slice(0, 12)} into ${repoDir}`);
  git(repoDir, ["init", "-q"]);
  git(repoDir, ["remote", "add", "origin", app.repo]);
  if (app.dir) git(repoDir, ["sparse-checkout", "set", "--no-cone", `/${app.dir}/`]);
  git(repoDir, ["fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", app.sha]);
  git(repoDir, ["checkout", "-q", "FETCH_HEAD"]);
  const head = git(repoDir, ["rev-parse", "HEAD"]);
  if (head !== app.sha) throw new Error(`${app.name}: fetched ${head}, not the pinned ${app.sha}`);
  if (!existsSync(appDir)) throw new Error(`${app.name}: ${app.dir} is not in ${app.repo} at ${app.sha.slice(0, 12)}`);
  writeFileSync(join(repoDir, ".git", "info", "exclude"), `${STAMP}\nnode_modules/\n`, { flag: "a" });
  const durationMs = Date.now() - t0;
  writeFileSync(
    stamp,
    `${JSON.stringify({ name: app.name, repo: app.repo, sha: app.sha, layout: CHECKOUT_LAYOUT, fetchedAt: new Date().toISOString(), durationMs }, null, 2)}\n`,
  );
  return { repoDir, appDir, cached: false, durationMs };
}

/** The plan as a Markdown table: what `--real-world ... --dry-run` prints. */
export function renderRealWorldPlan(apps, cfg = { apps }) {
  const rows = apps.map(
    (a) =>
      `| ${a.name} | ${a.framework} | [${a.repo.replace("https://github.com/", "")}](${a.repo}/tree/${a.sha})${a.dir ? ` \`${a.dir}\`` : ""} | \`${a.sha.slice(0, 12)}\` | ${a.licence} | ${a.packageManager}${a.lockfile ? "" : " (unlocked)"} | ${a.routes.join(" ")} | ${a.verified ? "yes" : "not yet"} |`,
  );
  const { missing } = coverage(cfg);
  return [
    `${apps.length} real-world app(s)`,
    "",
    "| App | Framework | Source | Pinned | Licence | Install | Routes | Verified |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
    ...(missing.length ? ["", `No app yet for: ${missing.join(", ")}`] : []),
  ].join("\n");
}
