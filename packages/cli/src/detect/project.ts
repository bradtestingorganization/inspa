/**
 * Project detection (#1426): what is the app in this folder, and how does it start?
 *
 * `detectProject(dir, fs)` answers from files alone: package.json, lockfiles, `.env*` and the framework
 * config. It is pure: every read goes through the injected `DetectFs` (`nodeDetectFs` in ./node-fs.ts is
 * the real one), nothing is spawned or imported from the project, and it never throws. A project it
 * cannot place comes back as `framework: "unknown"` with a `reason`.
 *
 * The result (`DetectedProject`):
 * - `framework`: vite | next | react-router | remix | astro | cra | webpack | unknown. Checked in this
 *   order: `@react-router/dev`, `@remix-run/dev`, astro, a vite.config, Next (next.config or a `next`
 *   dependency), `react-scripts`, a `vite` dependency, webpack. "A vite.config wins over Next" is the rule
 *   of `detectFramework` (../devserver.ts), which this agrees with: where that says "next" this says
 *   "next", and where it says "vite" this says vite, react-router or remix (the Vite-based ones).
 * - `configFile`: absolute path of the framework's config file, or null.
 * - `next` (only for next): `router` (app | pages | both | null, from `app/`, `pages/` and their `src/`
 *   forms) and `turbopack` (`--turbopack`/`--turbo` on the dev script; `--webpack` turns it off; with
 *   neither flag it is on from Next 16, where it is the default).
 * - `vite` (only for vite): `reactPlugin` babel (`@vitejs/plugin-react`) | swc (`...-react-swc`) | null,
 *   from the config's imports, then the dependencies.
 * - `reactMajor`: from the installed `node_modules/react` when there is one, else the first number of the
 *   `react` dependency range. null when the project has no React (the framework is still reported).
 * - `packageManager` + `packageManagerSource`: the `packageManager` field of the nearest package.json that
 *   has one, then the nearest lockfile, both looked up from `dir` to the workspace root (the first folder
 *   with `workspaces`, pnpm-workspace.yaml or `.git`). With neither: npm, source "default".
 * - `devScript`: `{ name, command }` picked from `dev`, `start`, `develop`, `serve`, then `start:dev` and its like, by what
 *   the command runs (a script it calls counts too): first the script that runs this framework's dev server, then one that runs any known dev
 *   server, then `dev` or `develop` whatever they run (a custom server). `start`/`serve` that run
 *   something else (`next start`, `node server.js`, `serve -s build`) are not dev scripts. null if none.
 * - `port` + `portSource`: `--port`/`-p`/`PORT=` on the dev script ("script"), then `PORT` in
 *   .env.development.local, .env.local, .env.development, .env ("env"), then a literal `server.port`
 *   (webpack: `devServer.port`) in the config ("config"), then the framework default ("default").
 *   It is where the dev server is expected, not a promise: a config can compute its port, Next does not
 *   read `PORT` from .env, and a busy port makes Vite move on. Callers that attach should probe it.
 */
import { basename, dirname, join } from "node:path";
import { VITE_CONFIG_NAMES } from "@inspa/core";
import { NEXT_CONFIG_FILES } from "../init-next.js";

/** The file reads `detectProject` needs. Both may throw; a throw counts as "not there". */
export interface DetectFs {
  /** UTF-8 contents of a file, or null when it does not exist or cannot be read. */
  readFile(path: string): string | null;
  /** True when a file or folder exists at `path`. */
  exists(path: string): boolean;
}

export type ProjectFramework = "vite" | "next" | "react-router" | "remix" | "astro" | "cra" | "webpack" | "unknown";
export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

export interface DetectedProject {
  dir: string;
  framework: ProjectFramework;
  /** Why the framework is unknown; null for a known one. */
  reason: string | null;
  configFile: string | null;
  next: { router: "app" | "pages" | "both" | null; turbopack: boolean } | null;
  vite: { reactPlugin: "babel" | "swc" | null } | null;
  reactMajor: number | null;
  packageManager: PackageManager;
  packageManagerSource: "packageManager" | "lockfile" | "default";
  devScript: { name: string; command: string } | null;
  port: number | null;
  portSource: "script" | "env" | "config" | "default" | null;
}

/** Lockfile names per level, in the ticket's order (a folder with two of them is ambiguous anyway). */
export const LOCKFILES: ReadonlyArray<readonly [string, PackageManager]> = [
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
];

/** Script names tried for the dev script, in order. */
export const DEV_SCRIPT_NAMES = ["dev", "start", "develop", "serve"] as const;

/** The port each framework's dev server listens on when nothing sets one. */
export const DEFAULT_PORTS: Readonly<Record<Exclude<ProjectFramework, "unknown">, number>> = {
  vite: 5173,
  next: 3000,
  "react-router": 5173,
  remix: 5173, // classic (non-Vite) Remix is 3000, handled in detectProject
  astro: 4321,
  cra: 3000,
  webpack: 8080,
};

const CONFIG_EXTS = ["ts", "mts", "mjs", "js", "cjs", "cts"];
const ASTRO_CONFIGS = CONFIG_EXTS.map((ext) => `astro.config.${ext}`);
const WEBPACK_CONFIGS = ["js", "cjs", "mjs", "ts"].flatMap((ext) => [`webpack.config.${ext}`, `webpack.dev.${ext}`, `webpack.config.dev.${ext}`]);
const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
const ENV_FILES = [".env.development.local", ".env.local", ".env.development", ".env"];

type Json = Record<string, unknown>;
type Family = Exclude<ProjectFramework, "unknown">;

/** Dev-server binaries: the framework each belongs to and whether the token after it means "dev". */
const DEV_BINARIES: Record<string, { family: Family; dev: (sub: string | undefined) => boolean }> = {
  vite: { family: "vite", dev: (s) => !["build", "preview", "optimize"].includes(s ?? "") },
  next: { family: "next", dev: (s) => s === "dev" },
  "react-router": { family: "react-router", dev: (s) => s === "dev" },
  remix: { family: "remix", dev: (s) => s === "dev" || s === "vite:dev" },
  astro: { family: "astro", dev: (s) => s === "dev" || s === "start" },
  "react-scripts": { family: "cra", dev: (s) => s === "start" },
  craco: { family: "cra", dev: (s) => s === "start" },
  "react-app-rewired": { family: "cra", dev: (s) => s === "start" },
  webpack: { family: "webpack", dev: (s) => s === "serve" || s === "server" || s === "s" },
  "webpack-dev-server": { family: "webpack", dev: () => true },
};

function isObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function validPort(text: string | undefined): number | null {
  if (!text || !/^\d+$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 && n <= 65535 ? n : null;
}

/** First number of a version or range: "^18.3.1" -> 18, "19.0.0-rc.1" -> 19, "latest" -> null. */
function majorOf(range: unknown): number | null {
  if (typeof range !== "string") return null;
  const m = range.replace(/^npm:[^@]*@?/, "").match(/\d+/);
  return m ? Number(m[0]) : null;
}

/**
 * Split a package.json script into simple commands (argv arrays), at `&&`, `||`, `;`, `|` and `&`.
 * A quoted string with spaces in it is a command of its own (`concurrently "vite" "tsc -w"`).
 */
export function splitScript(script: string): string[][] {
  const out: string[][] = [];
  let cur: string[] = [];
  const flush = () => {
    if (cur.length) out.push(cur);
    cur = [];
  };
  for (const m of script.matchAll(/(&&|\|\||[;|&])|((?:[^\s"';|&]+|"[^"]*"|'[^']*')+)/g)) {
    if (m[1]) {
      flush();
      continue;
    }
    const word = m[2] ?? "";
    const quoted = /^(?:"[^"]*"|'[^']*')$/.test(word) ? word.slice(1, -1) : null;
    if (quoted !== null && /\s/.test(quoted)) out.push(...splitScript(quoted));
    else cur.push(word.replace(/["']/g, ""));
  }
  flush();
  return out;
}

interface DevCommand {
  family: Family;
  argv: string[];
}

/** The first command of `script` that starts a known dev server, also through another script (`npm run webapp:dev`), or null. */
function findDevCommand(script: string, scripts: Json, seen: readonly string[] = []): DevCommand | null {
  for (const argv of splitScript(script)) {
    const run = argv.findIndex((w) => /^(npm|pnpm|yarn|bun)$/.test(w));
    const rest = run < 0 ? [] : argv.slice(run + 1).filter((w) => w !== "run" && w !== "run-script" && !w.startsWith("-"));
    const called = rest[0] === undefined || argv.includes("exec") ? [] : [rest[0]];
    // pnpm runs every script a pattern names: `pnpm run --parallel "/^dev:/"`.
    const pattern = /^\/\^?([\w:-]+)\$?\/$/.exec(called[0] ?? "")?.[1];
    for (const name of pattern ? Object.keys(scripts).filter((n) => n.startsWith(pattern)) : called) {
      const next = seen.includes(name) ? undefined : scripts[name];
      const through = typeof next === "string" ? findDevCommand(next, scripts, [...seen, name]) : null;
      if (through) return through;
    }
    for (let i = 0; i < argv.length; i++) {
      const bin = DEV_BINARIES[basename(argv[i] ?? "")];
      if (bin?.dev(argv[i + 1])) return { family: bin.family, argv };
    }
  }
  return null;
}

/** The arguments that give this project's dev script its port. None where they would not reach it: it has `PORT`, and says where it runs. */
export function portArgs(project: Pick<DetectedProject, "dir" | "framework" | "devScript">, port: string, fs: DetectFs): string[] {
  if (project.framework === "cra") return [];
  try {
    const { scripts } = JSON.parse(fs.readFile(join(project.dir, "package.json")) ?? "{}") as { scripts?: Record<string, unknown> };
    if (project.devScript && !scriptTakesPort(project.devScript.name, scripts ?? {})) return [];
  } catch {
    /* as any other script */
  }
  return ["--port", port];
}

/**
 * Whether arguments added to a script reach its dev server: they go to its last command, which may be another script. In
 * `build && pnpm run "/^dev:/"` or `concurrently "vite" "tsc -w"` they would go to something that stops at a `--port`.
 */
export function scriptTakesPort(name: string, scripts: Readonly<Record<string, unknown>>, seen: readonly string[] = []): boolean {
  const script = scripts[name];
  if (typeof script !== "string" || seen.includes(name)) return true;
  const last = script.split(/&&|\|\||[;|&]/).pop()!;
  const argv = splitScript(last)[0] ?? [];
  if (/["']\s*$/.test(last) || argv.some((w) => /^(concurrently|run-p|run-s|npm-run-all|turbo)$/.test(basename(w)))) return false;
  const run = argv.findIndex((w) => /^(npm|pnpm|yarn|bun)$/.test(w));
  const next = run < 0 ? undefined : argv.slice(run + 1).find((w) => w !== "run" && !w.startsWith("-"));
  if (next === undefined || typeof scripts[next] !== "string") return true;
  // npm keeps a `--port` for itself unless a `--` stands before it.
  return (argv[run] !== "npm" || argv.includes("--")) && scriptTakesPort(next, scripts, [...seen, name]);
}

/** `--port 3001`, `--port=3001`, `-p 3001` or `PORT=3001` in one command. */
function portInArgv(argv: string[]): number | null {
  for (let i = 0; i < argv.length; i++) {
    const m = (argv[i] ?? "").match(/^(?:--port|-p|PORT)(?:=(.*))?$/);
    if (!m) continue;
    const port = validPort(m[1] ?? (argv[i] === "PORT" ? undefined : argv[i + 1]));
    if (port !== null) return port;
  }
  return null;
}

function portInEnv(text: string): number | null {
  const m = text.match(/^\s*(?:export\s+)?PORT\s*=\s*["']?(\d+)["']?\s*(?:#.*)?$/m);
  return validPort(m?.[1]);
}

/** A literal `port: <n>` directly inside the `<key>: { ... }` block of a config source. */
export function portInConfig(source: string, key: "server" | "devServer"): number | null {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  for (const start of text.matchAll(new RegExp(`\\b${key}\\s*:\\s*\\{`, "g"))) {
    let depth = 1;
    for (let i = start.index + start[0].length; i < text.length && depth > 0; i++) {
      const ch = text[i];
      if (ch === "{" || ch === "[" || ch === "(") depth++;
      else if (ch === "}" || ch === "]" || ch === ")") depth--;
      else if (depth === 1 && ch === "p" && !/[\w$.]/.test(text[i - 1] ?? "")) {
        const m = text.slice(i).match(/^port\s*:\s*(\d+)\s*[,}\n\r]/);
        const port = validPort(m?.[1]);
        if (port !== null) return port;
      }
    }
  }
  return null;
}

/** Find the project in `dir`. Pure over `fs`; never throws. See the file header for each field. */
export function detectProject(dir: string, fs: DetectFs): DetectedProject {
  const read = (path: string): string | null => {
    try {
      return fs.readFile(path);
    } catch {
      return null;
    }
  };
  const exists = (path: string): boolean => {
    try {
      return fs.exists(path);
    } catch {
      return false;
    }
  };
  const readJson = (path: string): Json | null => {
    const text = read(path);
    if (text === null) return null;
    try {
      const v: unknown = JSON.parse(text);
      return isObject(v) ? v : null;
    } catch {
      return null;
    }
  };
  const firstExisting = (names: readonly string[]): string | null => {
    const name = names.find((n) => exists(join(dir, n)));
    return name ? join(dir, name) : null;
  };

  // `dir` and its parents, up to and including the workspace root.
  const chain: string[] = [];
  const manifests = new Map<string, Json | null>();
  for (let d = dir; chain.length < 64; d = dirname(d)) {
    chain.push(d);
    const manifest = readJson(join(d, "package.json"));
    manifests.set(d, manifest);
    const root = manifest?.workspaces !== undefined || exists(join(d, "pnpm-workspace.yaml")) || exists(join(d, ".git"));
    if (root || dirname(d) === d) break;
  }

  let packageManager: PackageManager = "npm";
  let packageManagerSource: DetectedProject["packageManagerSource"] = "default";
  for (const d of chain) {
    const field = manifests.get(d)?.packageManager;
    const m = typeof field === "string" ? field.trim().match(/^(npm|pnpm|yarn|bun)(?:@|$)/) : null;
    if (m) {
      packageManager = m[1] as PackageManager;
      packageManagerSource = "packageManager";
      break;
    }
  }
  if (packageManagerSource === "default") {
    search: for (const d of chain) {
      for (const [file, pm] of LOCKFILES) {
        if (!exists(join(d, file))) continue;
        packageManager = pm;
        packageManagerSource = "lockfile";
        break search;
      }
    }
  }

  const pkg = manifests.get(dir) ?? null;
  const deps: Record<string, unknown> = {};
  for (const field of DEP_FIELDS) if (isObject(pkg?.[field])) Object.assign(deps, pkg[field]);
  const scripts = isObject(pkg?.scripts) ? pkg.scripts : {};

  const viteConfig = firstExisting(VITE_CONFIG_NAMES);
  const nextConfig = firstExisting(NEXT_CONFIG_FILES);
  const astroConfig = firstExisting(ASTRO_CONFIGS);
  const webpackConfig = firstExisting(WEBPACK_CONFIGS);

  // `start:dev`, `web:dev`: only when one of them runs a dev server itself.
  const others = Object.keys(scripts).filter(
    (n) => /(^|:)(dev|start|serve|develop)(:|$)/.test(n) && !/^(pre|post)/.test(n) && !(DEV_SCRIPT_NAMES as readonly string[]).includes(n),
  );
  const candidates = [...DEV_SCRIPT_NAMES, ...others].flatMap((name) => {
    const command = scripts[name];
    return typeof command === "string" && command.trim() ? [{ name, command, dev: findDevCommand(command, scripts) }] : [];
  });

  let framework: ProjectFramework = "unknown";
  let configFile: string | null = null;
  if ("@react-router/dev" in deps) [framework, configFile] = ["react-router", viteConfig];
  else if ("@remix-run/dev" in deps) [framework, configFile] = ["remix", viteConfig];
  else if ("astro" in deps || astroConfig) [framework, configFile] = ["astro", astroConfig];
  else if (viteConfig) [framework, configFile] = ["vite", viteConfig];
  else if (nextConfig || "next" in deps) [framework, configFile] = ["next", nextConfig];
  else if ("react-scripts" in deps) framework = "cra";
  // Vitest brings `vite` into a webpack app: with no vite.config, the scripts say which one serves the app.
  else if ("vite" in deps && !(webpackConfig && !candidates.some((c) => c.dev?.family === "vite"))) framework = "vite";
  else if (webpackConfig || "webpack" in deps) [framework, configFile] = ["webpack", webpackConfig];

  let reason: string | null = null;
  if (framework === "unknown") {
    if (pkg) reason = "package.json names no known framework (vite, next, react-router, remix, astro, react-scripts, webpack)";
    else if (read(join(dir, "package.json")) === null) reason = `no package.json in ${dir}`;
    else reason = "package.json is not a valid JSON object";
  }

  // Dev script: the one chosen in Settings, then this framework's dev server, then any known dev server, then `dev`/`develop` as written.
  const families: ProjectFramework[] = framework === "react-router" || framework === "remix" ? [framework, "vite"] : [framework];
  const own = readJson(join(dir, ".inspa", "settings.json"))?.devScript;
  const ownCommand = typeof own === "string" ? scripts[own] : undefined;
  const chosen =
    (typeof own === "string" && typeof ownCommand === "string" ? { name: own, command: ownCommand, dev: findDevCommand(ownCommand, scripts) } : undefined) ??
    candidates.find((c) => c.dev && families.includes(c.dev.family)) ??
    candidates.find((c) => c.dev) ??
    candidates.find((c) => c.name === "dev" || c.name === "develop") ??
    null;
  const devScript = chosen ? { name: chosen.name, command: chosen.command } : null;

  let port: number | null = null;
  let portSource: DetectedProject["portSource"] = null;
  const setPort = (value: number | null, source: NonNullable<DetectedProject["portSource"]>) => {
    if (port === null && value !== null) [port, portSource] = [value, source];
  };
  if (chosen) {
    for (const argv of chosen.dev ? [chosen.dev.argv] : splitScript(chosen.command)) setPort(portInArgv(argv), "script");
  }
  if (pkg) {
    for (const file of ENV_FILES) {
      const text = port === null ? read(join(dir, file)) : null;
      if (text !== null) setPort(portInEnv(text), "env");
    }
    const configSource = port === null && configFile && framework !== "next" ? read(configFile) : null;
    if (configSource !== null) setPort(portInConfig(configSource, framework === "webpack" ? "devServer" : "server"), "config");
    if (framework === "remix" && !viteConfig) setPort(3000, "default");
    else if (framework !== "unknown") setPort(DEFAULT_PORTS[framework], "default");
  }

  let next: DetectedProject["next"] = null;
  if (framework === "next") {
    const app = exists(join(dir, "app")) || exists(join(dir, "src", "app"));
    const pages = exists(join(dir, "pages")) || exists(join(dir, "src", "pages"));
    const argv = chosen?.dev?.argv ?? [];
    const flag = argv.some((a) => a === "--turbopack" || a === "--turbo");
    const turbopack = flag || (!argv.includes("--webpack") && (majorOf(deps.next) ?? 0) >= 16);
    next = { router: app && pages ? "both" : app ? "app" : pages ? "pages" : null, turbopack };
  }

  let vite: DetectedProject["vite"] = null;
  if (framework === "vite") {
    const source = (configFile && read(configFile)) || "";
    const swc = "@vitejs/plugin-react-swc";
    const babel = "@vitejs/plugin-react";
    const fromConfig = source.includes(swc) ? "swc" : source.includes(babel) ? "babel" : null;
    vite = { reactPlugin: fromConfig ?? (swc in deps ? "swc" : babel in deps ? "babel" : null) };
  }

  let reactMajor: number | null = null;
  for (const d of chain) {
    const installed = readJson(join(d, "node_modules", "react", "package.json"));
    if (installed) {
      reactMajor = majorOf(installed.version);
      break;
    }
  }
  reactMajor ??= majorOf(deps.react);

  return { dir, framework, reason, configFile, next, vite, reactMajor, packageManager, packageManagerSource, devScript, port, portSource };
}
