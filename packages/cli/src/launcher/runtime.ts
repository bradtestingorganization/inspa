/**
 * Which Node.js and package manager run a project's own commands, for the desktop app (#1469).
 *
 * The launcher and every project session run on the Node that started them: in the desktop app that is the app's
 * own (`Resources/runtime/bin/node`, #1468), which the shell names in `INSPA_BUNDLED_BIN`. A project's install and
 * its `dev` script are the project's commands, and they run through PATH. The rule (the desktop-shell decision record,
 * Runtime):
 *
 * 1. **The designer's own toolchain first**, when there is one and it satisfies what the project asks for
 *    (`.nvmrc`, `.node-version`, `engines.node`, `volta.node`, nearest first): a project that pins Node 20 gets
 *    the designer's Node 20.
 * 2. **The app's own Node as the fallback**: when there is no Node on this computer, or the one there does not
 *    satisfy the project and the app's does. Its folder then goes first on PATH, so `node`, `npm`, `npx` and
 *    `corepack` all come from it.
 * 3. **Never a silent mismatch**: when nothing satisfies the project, or the project's `packageManager` names an
 *    npm version other than the one that runs, `note` says so in plain words, and the launcher shows it.
 *
 * A Finder-started app inherits only `/usr/bin:/bin:/usr/sbin:/sbin`, which misses Homebrew, nvm, fnm, Volta and
 * asdf. So in the app (`INSPA_BUNDLED_BIN` set) `prepareRuntimeEnv()` reads the login shell's PATH once
 * (`$SHELL -ilc`, 4 s at most) and the launcher's PATH becomes: the login shell's, what it inherited, Homebrew's
 * two folders, the app's tools folder (pnpm and Yarn fetched through Corepack), then the app's runtime last.
 * Everything the launcher starts inherits that PATH; `projectToolchain(dir)` gives the PATH for one project.
 *
 * Agents: the Claude Code and Codex executables are not in the app and are not looked up here (a user's own
 * `claude` is the wrong version for the SDK). Fetching the SDK-matched one into the tools folder is #1481/#1482.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { detectPackageManager, findOnPath, ownPnpm, toolsDir } from "./package-manager.js";

/** Set by the desktop shell: the folder with the app's own `node`, `npm`, `npx` and `corepack`. */
export const BUNDLED_BIN_ENV = "INSPA_BUNDLED_BIN";

const isWindows = process.platform === "win32";
const pathKey = (env: NodeJS.ProcessEnv): string => Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
const split = (p: string | undefined | null): string[] => (p ?? "").split(delimiter).filter(Boolean);
const same = (a: string, b: string): boolean => {
  if (a === b) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
};

/** The app's own runtime folder, when it has one and it holds a `node`. */
export function bundledBin(env: NodeJS.ProcessEnv = process.env): string | null {
  const dir = env[BUNDLED_BIN_ENV];
  if (!dir) return null;
  return existsSync(join(dir, isWindows ? "node.exe" : "node")) ? dir : null;
}

// --- the launcher's PATH -----------------------------------------------------------------------------

const START = "__INSPA_PATH_START__";
const END = "__INSPA_PATH_END__";

/**
 * The PATH an interactive login shell sets up, or null (no shell, timeout, nothing printed). The value is
 * fenced by markers, because a profile may print a greeting; fish joins its PATH list with spaces.
 */
export function readLoginShellPath(options: { shell?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<string | null> {
  if (isWindows) return Promise.resolve(null);
  const env = options.env ?? process.env;
  let shell = options.shell ?? env.SHELL;
  if (!shell) {
    try {
      shell = userInfo().shell ?? undefined;
    } catch {
      /* no passwd entry */
    }
  }
  if (!shell) return Promise.resolve(null);
  const timeoutMs = options.timeoutMs ?? 4000;
  return new Promise((resolve) => {
    let out = "";
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(shell, ["-ilc", `printf '%s%s%s' '${START}' "$PATH" '${END}'`], {
        stdio: ["ignore", "pipe", "ignore"],
        detached: true,
        env: { ...env, TERM: "dumb" },
      });
    } catch {
      return finish(null);
    }
    const timer = setTimeout(() => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        /* gone */
      }
      finish(null);
    }, timeoutMs);
    child.stdout?.on("data", (b: Buffer) => (out += b.toString()));
    child.on("error", () => finish(null));
    child.on("close", () => {
      const m = new RegExp(`${START}([\\s\\S]*?)${END}`).exec(out);
      const value = m?.[1]?.trim() ?? "";
      if (!value) return finish(null);
      finish(!value.includes(":") && value.includes(" /") ? value.split(/\s+/).join(":") : value);
    });
  });
}

export interface BasePathInput {
  /** What the launcher inherited. */
  inherited: string | undefined;
  /** The login shell's PATH, when read. */
  login: string | null;
  /** The app's runtime folder, when it has one. */
  bundled: string | null;
  /** The app's tools folder's `bin` (Corepack's pnpm and Yarn). */
  tools: string | null;
  /** Add Homebrew's folders (default true). */
  extras?: boolean;
}

/**
 * Only absolute folders: `.`, an empty entry (which means `.`) or any relative entry would make a project's own
 * `./node` or `./npm` run instead of the one the launcher names (QA of #1659).
 */
export function cleanPath(raw: string | undefined | null): { parts: string[]; dropped: string[] } {
  const parts: string[] = [];
  const dropped: string[] = [];
  // No PATH at all (a login shell that did not answer) is not an empty entry: nothing was left out.
  if (!raw) return { parts, dropped };
  for (const p of raw.split(delimiter)) {
    if (isAbsolute(p)) parts.push(p);
    else dropped.push(p);
  }
  return { parts, dropped };
}

/** The left-out entries in words: `"."`, `"node_modules/.bin"`, and an empty entry (`::` or a colon at an end) as such. */
export function describeDropped(dropped: readonly string[]): string {
  const named = [...new Set(dropped.filter((d) => d !== ""))].map((d) => `"${d}"`);
  const empty = dropped.some((d) => d === "") ? ["an empty entry"] : [];
  const all = [...named, ...empty];
  return all.length <= 1 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`;
}

/**
 * The sentence when the login shell's PATH could not be read (once at start, and on each project's note). It names
 * no Node: which one runs is a fact of each project's PATH, said next to it from the resolved executable.
 */
export function loginShellWarning(seconds: number): string {
  return `Inspa could not read your shell's PATH within ${seconds} s (your shell's start-up files may be slow), so it used the default PATH: a Node.js installed with nvm, fnm, Volta or asdf may not be found.`;
}

/**
 * The launcher's PATH: the login shell's, the inherited one, Homebrew's folders, the tools folder, the app's runtime
 * last; absolute folders only, each once. `dropped`: the entries left out because they were not absolute.
 */
export function basePath(input: BasePathInput): { path: string; dropped: string[] } {
  const extras = isWindows || input.extras === false ? [] : ["/opt/homebrew/bin", "/usr/local/bin"];
  const login = cleanPath(input.login);
  const inherited = cleanPath(input.inherited);
  const parts = [...login.parts, ...inherited.parts, ...extras, ...(input.tools ? [input.tools] : [])];
  const out: string[] = [];
  for (const p of parts) {
    if (input.bundled && same(p, input.bundled)) continue;
    if (!out.includes(p)) out.push(p);
  }
  if (input.bundled) out.push(input.bundled);
  return { path: out.join(delimiter), dropped: [...new Set([...login.dropped, ...inherited.dropped])] };
}

export interface RuntimeEnv {
  /** The launcher's PATH (now also `process.env.PATH`). */
  path: string;
  bundled: string | null;
  /** read: the login shell answered; skipped: not in the desktop app; failed: no answer in time. */
  loginShell: "read" | "skipped" | "failed";
  /** PATH entries left out because they were not absolute (`.`, `""` for an empty entry, relative). */
  dropped: string[];
  /** Set when the login shell did not answer in time: the warning, in words. */
  warning: string | null;
}

let prepared: Promise<RuntimeEnv> | null = null;
/** What `prepareRuntimeEnv` left out of the launcher's PATH, and its warning, for the per-project note. */
let droppedAtStart: string[] = [];
let warningAtStart: string | null = null;
/** How long the login shell gets to answer. */
export const LOGIN_SHELL_TIMEOUT_MS = 4000;

/**
 * Once per launcher: build its PATH (above) and put it in `process.env`, so every process the launcher starts
 * (sessions, clones, installs, dev servers) inherits it. Outside the desktop app it changes nothing.
 */
export function prepareRuntimeEnv(env: NodeJS.ProcessEnv = process.env, options: { extras?: boolean } = {}): Promise<RuntimeEnv> {
  prepared ??= (async () => {
    const bundled = bundledBin(env);
    if (!bundled) return { path: env[pathKey(env)] ?? "", bundled: null, loginShell: "skipped" as const, dropped: [], warning: null };
    // `INSPA_LOGIN_SHELL=0`: exactly the inherited PATH, no login shell and no Homebrew folders (tests, support).
    // Windows has no login shell to ask: an app there inherits the user's full PATH, so nothing failed and nothing is warned about.
    const exact = env.INSPA_LOGIN_SHELL === "0" || isWindows;
    const login = exact ? null : await readLoginShellPath({ env, timeoutMs: LOGIN_SHELL_TIMEOUT_MS });
    const key = pathKey(env);
    const { path, dropped } = basePath({ inherited: env[key], login, bundled, tools: join(toolsDir(env), "bin"), extras: !exact && options.extras !== false });
    env[key] = path;
    droppedAtStart = dropped;
    const failed = !exact && login === null;
    warningAtStart = failed ? loginShellWarning(LOGIN_SHELL_TIMEOUT_MS / 1000) : null;
    return { path, bundled, loginShell: exact ? ("skipped" as const) : failed ? ("failed" as const) : ("read" as const), dropped, warning: warningAtStart };
  })();
  return prepared;
}

/** For tests: forget the prepared PATH. */
export function resetRuntimeEnv(): void {
  prepared = null;
  droppedAtStart = [];
  warningAtStart = null;
}

// --- what the project asks for -----------------------------------------------------------------------

export interface NodeWanted {
  /** As written: "20", ">=18.18 <23", "lts/iron". */
  range: string;
  /** Where it was found, relative to the project folder: ".nvmrc", "package.json engines.node", ... */
  from: string;
}

const readText = (file: string): string | null => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

/**
 * The Node.js version the project asks for: `.nvmrc` or `.node-version` (from `dir` up to `root`, nearest first;
 * what version managers read), else `volta.node`, else `engines.node` of the nearest package.json. Null: no wish.
 */
export function wantedNode(dir: string, root: string = dir): NodeWanted | null {
  const folders: string[] = [];
  for (let d = dir; ; d = dirname(d)) {
    folders.push(d);
    if (d === root || dirname(d) === d || folders.length > 32) break;
  }
  for (const d of folders) {
    for (const f of [".nvmrc", ".node-version"]) {
      const v = readText(join(d, f))
        ?.split("\n")
        .map((l) => l.replace(/#.*/, "").trim())
        .find(Boolean);
      if (v) return { range: v, from: d === dir ? f : join(d.slice(dir.length + 1) || ".", f) };
    }
  }
  for (const d of folders) {
    const pkg = readManifest(join(d, "package.json"));
    if (!pkg) continue;
    const where = d === dir ? "package.json" : join(d.slice(dir.length + 1) || ".", "package.json");
    if (typeof pkg.volta?.node === "string" && pkg.volta.node.trim()) return { range: pkg.volta.node.trim(), from: `${where} volta.node` };
    if (typeof pkg.engines?.node === "string" && pkg.engines.node.trim()) return { range: pkg.engines.node.trim(), from: `${where} engines.node` };
  }
  return null;
}

type Manifest = { engines?: { node?: unknown }; volta?: { node?: unknown } };
function readManifest(file: string): Manifest | null {
  try {
    const json: unknown = JSON.parse(readText(file) ?? "null");
    return typeof json === "object" && json !== null ? (json as Manifest) : null;
  } catch {
    return null;
  }
}

/** Node's LTS code names, for `.nvmrc` files that say `lts/iron`. */
const LTS: Readonly<Record<string, number>> = {
  argon: 4,
  boron: 6,
  carbon: 8,
  dubnium: 10,
  erbium: 12,
  fermium: 14,
  gallium: 16,
  hydrogen: 18,
  iron: 20,
  jod: 22,
  krypton: 24,
};

type V = [number, number, number];
const cmp = (a: V, b: V): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function parseVersion(v: string): V | null {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : null;
}

/** A partial version: "20", "20.1", "20.x", "*". Missing parts are null. */
type P = [number | null, number | null, number | null];
function parsePartial(v: string): P | null {
  const s = v
    .trim()
    .replace(/^v/, "")
    .replace(/[-+].*$/, "");
  if (s === "" || s === "*" || s === "x" || s === "X") return [null, null, null];
  const parts = s.split(".");
  if (parts.length > 3) return null;
  const out: (number | null)[] = [];
  for (const p of parts) {
    if (/^[xX*]$/.test(p)) out.push(null);
    else if (/^\d+$/.test(p)) out.push(Number(p));
    else return null;
  }
  const p: P = [out[0] ?? null, out[1] ?? null, out[2] ?? null];
  // "20.x.3" is not a version.
  if (p[0] === null && (p[1] !== null || p[2] !== null)) return null;
  if (p[1] === null && p[2] !== null) return null;
  return p;
}

type Test = (v: V) => boolean;
const lo = (p: P): V => [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0];
/** The first version past a partial: 20 -> 21.0.0, 20.1 -> 20.2.0, 20.1.2 -> 20.1.3. */
const past = (p: P): V | null => {
  if (p[0] === null) return null;
  if (p[1] === null) return [p[0] + 1, 0, 0];
  if (p[2] === null) return [p[0], p[1] + 1, 0];
  return [p[0], p[1], p[2] + 1];
};

function comparator(token: string): Test | null {
  const m = /^(\^|~>?|>=|<=|>|<|=)?(.*)$/.exec(token);
  if (!m) return null;
  const op = m[1] ?? "";
  const p = parsePartial(m[2] ?? "");
  if (!p) return null;
  const min = lo(p);
  const end = past(p);
  switch (op) {
    case "":
    case "=":
      return end === null ? () => true : (v) => cmp(v, min) >= 0 && cmp(v, end) < 0;
    case ">=":
      return (v) => cmp(v, min) >= 0;
    case ">":
      return end === null ? () => false : (v) => cmp(v, end) >= 0;
    case "<":
      return p[0] === null ? () => false : (v) => cmp(v, min) < 0;
    case "<=":
      return end === null ? () => true : (v) => cmp(v, end) < 0;
    case "^": {
      if (p[0] === null) return () => true;
      const top: V = p[0] > 0 || p[1] === null ? [p[0] + 1, 0, 0] : p[1] > 0 || p[2] === null ? [0, p[1] + 1, 0] : [0, 0, (p[2] ?? 0) + 1];
      return (v) => cmp(v, min) >= 0 && cmp(v, top) < 0;
    }
    default: {
      // ~ and ~>: the minor is fixed when given.
      if (p[0] === null) return () => true;
      const top: V = p[1] === null ? [p[0] + 1, 0, 0] : [p[0], p[1] + 1, 0];
      return (v) => cmp(v, min) >= 0 && cmp(v, top) < 0;
    }
  }
}

/**
 * Does Node `version` satisfy `range`? The forms Node projects use: an exact or partial version (`20`, `20.11`,
 * `v20.11.1`), `x` wildcards, `^ ~ > >= < <= =`, `a - b`, space for "and", `||` for "or", and the `.nvmrc` aliases
 * `node`, `lts/*`, `lts/<name>`. Null when the range is not one of these (the caller then does not judge).
 */
export function satisfies(version: string, range: string): boolean | null {
  const v = parseVersion(version);
  if (!v) return null;
  const r = range.trim().toLowerCase();
  if (["", "*", "node", "stable", "latest", "current", "lts/*", "lts"].includes(r)) return true;
  const lts = /^lts\/(\w+)$/.exec(r);
  if (lts) {
    const major = LTS[lts[1] ?? ""];
    return major === undefined ? null : v[0] === major;
  }
  let any = false;
  for (const alt of r.split("||")) {
    const set = alt.trim().replace(/(>=|<=|>|<|=|\^|~>?)\s+/g, "$1");
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(set);
    const tokens = hyphen ? [`>=${hyphen[1]}`, `<=${hyphen[2]}`] : set.split(/\s+/).filter(Boolean);
    const tests = tokens.map(comparator);
    if (tests.some((t) => t === null)) return null;
    if ((tests as Test[]).every((t) => t(v))) any = true;
  }
  return any;
}

// --- versions of what is on this computer -------------------------------------------------------------

const versions = new Map<string, Promise<string | null>>();

/**
 * What `<bin> --version` prints (without a leading v), cached per executable, its modification time, PATH and
 * folder. `cwd`: a Corepack shim answers with the version the project there pins.
 */
export function versionOf(bin: string, env: NodeJS.ProcessEnv = process.env, cwd?: string, timeoutMs = 8000): Promise<string | null> {
  let stamp: number;
  try {
    stamp = statSync(bin).mtimeMs;
  } catch {
    return Promise.resolve(null);
  }
  const key = `${bin}\0${stamp}\0${env[pathKey(env)] ?? ""}\0${cwd ?? ""}`;
  let hit = versions.get(key);
  if (!hit) {
    hit = new Promise((resolve) => {
      let out = "";
      const child = spawn(bin, ["--version"], { cwd, stdio: ["ignore", "pipe", "ignore"], env, windowsHide: true, shell: isWindows && !/\.exe$/i.test(bin) });
      const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
      child.stdout?.on("data", (b: Buffer) => (out += b.toString()));
      child.on("error", () => {
        clearTimeout(timer);
        resolve(null);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        const line = out
          .split("\n")
          .map((l) => l.trim())
          .find((l) => /^v?\d+\.\d+/.test(l));
        resolve(code === 0 && line ? line.replace(/^v/, "") : null);
      });
    });
    versions.set(key, hit);
  }
  return hit;
}

/** The npm that ships next to a Node executable (`<bin>/../lib/node_modules/npm`), read without running it. */
export function npmNextTo(nodeBin: string): string | null {
  for (const dir of [join(dirname(nodeBin), "..", "lib", "node_modules", "npm"), join(dirname(nodeBin), "node_modules", "npm")]) {
    try {
      const v = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version?: unknown }).version;
      if (typeof v === "string") return v;
    } catch {
      /* not there */
    }
  }
  return null;
}

/** What the launcher itself runs on, for `GET /api/launcher/health`. */
export function launcherRuntime(env: NodeJS.ProcessEnv = process.env): { node: string; npm: string | null; bundled: boolean } {
  const bundled = bundledBin(env);
  return {
    node: process.versions.node,
    npm: npmNextTo(process.execPath),
    bundled: bundled !== null && same(dirname(process.execPath), bundled),
  };
}

// --- one project's toolchain --------------------------------------------------------------------------

export interface Toolchain {
  /** The Node a project command gets from PATH; null when there is none at all. */
  node: { path: string; version: string | null; source: "yours" | "inspa" } | null;
  /** What the project asks for, if anything. */
  wanted: NodeWanted | null;
  /** Does `node` satisfy `wanted`? null when there is no wish, or it cannot be judged. */
  matches: boolean | null;
  /** The package manager the project uses and the one PATH gives (for npm: the npm next to that Node). */
  manager: { name: string; path: string | null; version: string | null; wanted: string | null };
  /** One or two plain sentences when something does not match or is missing; null when all is as asked. */
  note: string | null;
  /** The PATH for this project's commands, and COREPACK_HOME when the manager is the tools folder's Corepack shim. */
  env: { PATH: string; COREPACK_HOME?: string };
}

export interface ToolchainOptions {
  /** Default `process.env` (after `prepareRuntimeEnv`). */
  env?: NodeJS.ProcessEnv;
  /** Default `bundledBin(env)`. */
  bundled?: string | null;
}

const NODE = isWindows ? "node.exe" : "node";

/** Which Node and package manager this project's commands get, and the PATH that gives them. See the file header. */
export async function projectToolchain(dir: string, options: ToolchainOptions = {}): Promise<Toolchain> {
  const env = options.env ?? process.env;
  const bundled = options.bundled === undefined ? bundledBin(env) : options.bundled;
  const key = pathKey(env);
  const cleaned = cleanPath(env[key]);
  const base = cleaned.parts;
  const dropped = [...new Set([...droppedAtStart, ...cleaned.dropped])];
  const userPath = base.filter((p) => !(bundled && same(p, bundled))).join(delimiter);
  const pm = detectPackageManager(dir);
  const wanted = wantedNode(dir, pm.root);

  const yoursBin = findOnPath("node", { ...env, [key]: userPath });
  const yours = yoursBin ? { path: yoursBin, version: await versionOf(yoursBin, env) } : null;
  const inspaBin = bundled ? join(bundled, NODE) : null;
  const inspa = inspaBin
    ? { path: inspaBin, version: same(dirname(process.execPath), bundled ?? "") ? process.versions.node : await versionOf(inspaBin, env) }
    : null;
  const fits = (n: { version: string | null } | null) => (n && wanted && n.version ? satisfies(n.version, wanted.range) : null);

  let pick: "yours" | "inspa" | null;
  if (yours && (wanted === null || fits(yours) !== false)) pick = "yours";
  else if (inspa && (!yours || fits(inspa) === true)) pick = "inspa";
  else pick = yours ? "yours" : null;

  const intended = pick === "yours" ? yours : pick === "inspa" ? inspa : null;
  // Absolute folders only (above), so `node` on this PATH, and a script's `#!/usr/bin/env node`, is the intended one:
  // the first node of `base` for "yours", the bundled one put first for "inspa".
  let PATH = pick === "inspa" && bundled ? [bundled, ...split(userPath)].join(delimiter) : base.join(delimiter);
  const tools = toolsDir(env);
  // The app's own pnpm for an old lockfile also starts the app: a newer one would first install the packages again.
  const own = ownPnpm(pm, env);
  const onPath = own && findOnPath(pm.name, { ...env, [key]: PATH });
  if (own && (!onPath || same(dirname(onPath), join(tools, "bin")))) PATH = [dirname(own), PATH].join(delimiter);
  // The facts, not the intent: what `node` resolves to on that PATH is what runs, and the card, the note and the
  // health answer are all built from it (QA of #1659).
  const runsPath = findOnPath("node", { ...env, [key]: PATH });
  const runsSource: "yours" | "inspa" | null = runsPath === null ? null : bundled && same(dirname(runsPath), bundled) ? "inspa" : "yours";
  const chosen =
    runsPath === null ? null : { path: runsPath, version: intended && same(intended.path, runsPath) ? intended.version : await versionOf(runsPath, env) };
  pick = runsSource;
  const matches = chosen ? fits(chosen) : null;

  // The package manager: what PATH gives for it (npm from the chosen Node's folder when it ships one).
  const managerPath = findOnPath(pm.name, { ...env, [key]: PATH });
  // Inspa's own Corepack shims keep what they download in the tools folder (package-manager.ts), also when the dev server runs.
  const corepackHome = managerPath !== null && same(dirname(managerPath), join(tools, "bin")) ? { COREPACK_HOME: join(tools, "corepack") } : {};
  const pathEnv = { ...env, [key]: PATH, COREPACK_ENABLE_DOWNLOAD_PROMPT: "0", COREPACK_ENABLE_AUTO_PIN: "0", ...corepackHome };
  const managerVersion =
    managerPath === null
      ? null
      : pm.name === "npm" && chosen && same(dirname(managerPath), dirname(chosen.path))
        ? (npmNextTo(chosen.path) ?? (await versionOf(managerPath, pathEnv, pm.root)))
        : await versionOf(managerPath, pathEnv, pm.root);

  const notes: string[] = [];
  const label = (n: { version: string | null; source: "yours" | "inspa" }) =>
    `Node.js ${n.version ?? "(version unknown)"}${n.source === "inspa" ? " that comes with Inspa" : " on this computer"}`;
  const ran = chosen && pick ? label({ version: chosen.version, source: pick }) : null;
  if (!chosen || !ran) notes.push("Node.js is not on this computer, so the project's commands cannot run. Install Node.js from nodejs.org, then try again.");
  else if (wanted && matches === false) {
    notes.push(
      `This project asks for Node.js ${wanted.range} (${wanted.from}), and no Node.js here matches it: Inspa runs it with ${ran}. If it does not start, install Node.js ${wanted.range}.`,
    );
  } else if (pick === "inspa" && yours && wanted) {
    notes.push(
      `This project asks for Node.js ${wanted.range} (${wanted.from}). The Node.js on this computer is ${yours.version ?? "another version"}, so Inspa runs it with ${ran}.`,
    );
  }
  if (warningAtStart) notes.push(`${warningAtStart}${ran ? ` This project runs with ${ran}.` : ""}`);
  if (dropped.length) {
    notes.push(
      `Inspa left ${describeDropped(dropped)} out of the PATH it runs the project with, because ${dropped.length === 1 ? "it is not a full folder path" : "they are not full folder paths"}: a node or npm inside the project folder cannot run instead of the one named here.`,
    );
  }
  if (pm.name === "npm" && pm.version && managerVersion && pm.version.split(".")[0] !== managerVersion.split(".")[0]) {
    notes.push(`This project asks for npm ${pm.version} (package.json packageManager); npm ${managerVersion} runs it.`);
  }
  return {
    node: chosen && pick ? { path: chosen.path, version: chosen.version, source: pick } : null,
    wanted,
    matches,
    manager: { name: pm.name, path: managerPath, version: managerVersion, wanted: pm.version },
    note: notes.length ? notes.join(" ") : null,
    env: { PATH, ...corepackHome },
  };
}

/** What the launcher shows about a toolchain: "Node.js 24.22.2 (Inspa's own) · npm 11.19.1". */
export interface ToolchainView {
  node: string | null;
  nodeSource: "yours" | "inspa" | null;
  manager: string;
  managerVersion: string | null;
  note: string | null;
}

export function toolchainView(t: Toolchain): ToolchainView {
  return { node: t.node?.version ?? null, nodeSource: t.node?.source ?? null, manager: t.manager.name, managerVersion: t.manager.version, note: t.note };
}
