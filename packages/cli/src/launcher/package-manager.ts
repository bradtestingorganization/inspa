/**
 * The project's package manager, for the desktop app (#1475). A designer never sees a terminal, so the
 * app has to answer three questions by itself before it can install a project's packages (./install.ts):
 *
 * `detectPackageManager(dir)`: which one does this project use? npm, pnpm, yarn or bun, as
 * `detectProject` (../detect) decides it: the `packageManager` field of the nearest package.json that has
 * one, then the nearest lockfile, looked up from `dir` to the workspace root; with neither, npm. On top
 * of that answer it reports
 * - `version` (the exact one the `packageManager` field names; else the major its `engines` or an old lockfile asks for;
 *   else null), `needs` (which versions can install it at all) and `major` (from the version; a v1 yarn.lock means 1),
 * - `root`: the folder installs run in. In a monorepo that is the workspace root (`findWorkspace`,
 *   ../workspace), from any package inside it; otherwise the folder with the package.json (or with the
 *   lockfile, when that sits above it),
 * - `lockfile`: the lockfile of that manager, when there is one,
 * - `ambiguous`: set when the lockfile decided and the folder holds lockfiles of two managers. It lists
 *   them and names the one chosen (the same one `detectProject` picks, so the whole app agrees).
 *
 * `ensurePackageManager(name, options)`: where is its executable, and if it is not on this computer, get
 * it. It looks on PATH, then (npm only) next to the running Node, then in the app's own folder
 * `<configDir>/tools`. A missing one is put into that folder and nowhere else:
 * - pnpm, yarn: with Corepack, when the Node in use ships it: `corepack enable --install-directory
 *   <tools>/bin <name>`, with `COREPACK_HOME=<tools>/corepack`, so the launcher and what it downloads stay
 *   in the app's folder. Corepack then runs the version the project pins.
 * - pnpm, yarn without Corepack, and bun: `npm install --prefix <tools>/<name> --ignore-scripts`, a plain
 *   local install of the registry package (for bun the executable is the platform package's file). A link to it goes
 *   into <tools>/bin, which is on the PATH of everything the app starts (./runtime.ts): the project's dev server too.
 * - One that is here but can't install the project (`fitsProject`: pnpm 8 for a workspace file of pnpm 10, a pnpm too
 *   new for an old lockfile, Yarn 1 for a Yarn 4 project): the same local install, in a folder of its own
 *   (`<tools>/pnpm-10`) and without the link. The person's own stays as it is and runs every other project.
 *   `ownManagers` finds the copy again to start the app (./runtime.ts).
 * - npm: it comes with Node.js and cannot be fetched without it; that is reported, not worked around.
 * What it never does: install globally (no `-g`, `--global=false` is passed), use sudo, run a remote
 * install script (no `curl | sh`), run a package's install scripts, or touch the user's shell profile.
 * There is no opt-in for any of these: a caller that wants a global install has to do it itself.
 * It never throws. It returns `{ ok: true, bin, version, source, env }` (`env` holds the variables every
 * later run of the manager needs: PATH with the executable's folder first, and Corepack's settings), or
 * `{ ok: false, kind, what, fix }` in plain words when the manager cannot be obtained. `log` has
 * everything the commands printed.
 *
 * `needsInstall(dir)`: true when the install root has no node_modules (and no Yarn PnP file), or its
 * lockfile was written after the last install. `installState(dir)` says which.
 *
 * `spawnLines` is the process helper both files use. Like the dev server manager (./devserver-manager.ts)
 * it runs the command without a shell in its own process group, strips ANSI codes, and kills the whole
 * tree; nothing it starts outlives it.
 */
import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { configDir } from "../config-dir.js";
import { detectProject, LOCKFILES, type DetectFs, type PackageManager } from "../detect/project.js";
import { findWorkspace, nodeWorkspaceFs, type WorkspaceFs } from "../workspace/index.js";
import { stripAnsi } from "./devserver-manager.js";
import { readInstallFix } from "./install-fix.js";
import { recordGroup } from "./owned.js";
import { compareVersions, parseVersion, satisfies } from "./version-range.js";

export type { PackageManager };

const isWindows = process.platform === "win32";

/** How each manager is written in a sentence. */
export const MANAGER_NAMES: Readonly<Record<PackageManager, string>> = { npm: "npm", pnpm: "pnpm", yarn: "Yarn", bun: "Bun" };

// --- detect ------------------------------------------------------------------------------------------

export interface DetectedPackageManager {
  name: PackageManager;
  /** The exact version the `packageManager` field names ("9.15.4"), or the major the project's files ask for ("9"); else null. */
  version: string | null;
  /** First number of `version`; 1 for a v1 yarn.lock; else null. */
  major: number | null;
  /** What decided `name`. "default": nothing in the project says, so npm. */
  source: "packageManager" | "lockfile" | "default";
  /** The folder installs run in: the workspace root in a monorepo. */
  root: string;
  /** Absolute path of this manager's lockfile, or null when the project has none. */
  lockfile: string | null;
  /** Set when the lockfile decided and lockfiles of more than one manager sit side by side. */
  ambiguous: { lockfiles: string[]; managers: PackageManager[]; chosen: PackageManager } | null;
  needs: ManagerNeeds;
  /** Options for every install, from the fix the person's AI found (./install-fix.ts). */
  flags: string[];
}

/** Which versions of its manager can install a project. */
export interface ManagerNeeds {
  /** What its `packageManager` field names. */
  pin: string | null;
  /** What its AI fix chose (./install-fix.ts): only this one will do. */
  only: string | null;
  /** Older ones stop at one of its files. */
  atLeast: string | null;
  /** Newer majors do not read its lockfile. */
  atMost: string | null;
  /** The range its package.json asks for, where the manager stops when it isn't met. */
  range: string | null;
}

const safe = <T>(read: () => T, fallback: T): T => {
  try {
    return read();
  } catch {
    return fallback;
  }
};

/**
 * The last major of pnpm that reads a lockfile the newest pnpm no longer does, or null. The newest one would install
 * other versions than the lockfile names, or, with `CI` set, nothing at all.
 */
function pnpmForLockfile(text: string | null): string | null {
  const format = Number(/^lockfileVersion:\s*['"]?(\d+)/m.exec(text?.slice(0, 400) ?? "")?.[1] ?? Number.NaN);
  return format < 6 ? "7" : format < 9 ? "9" : null;
}

/** Whether a manager's `version` can install and run the project. */
export function fitsProject({ name, needs }: Pick<DetectedPackageManager, "name" | "needs">, version: string): boolean {
  const v = parseVersion(version);
  if (!v) return true;
  const before = (other: string | null) => other !== null && compareVersions(v, parseVersion(other) ?? [0, 0, 0]) < 0;
  const { pin, only, atLeast, atMost, range } = needs;
  if (only) return `${version}.`.startsWith(`${only}.`);
  // These fetch and run the pinned version by themselves.
  if (name === "pnpm" && pin && !before("10.5")) return true;
  if (before(atLeast) || (atMost !== null && v[0] > Number(atMost))) return false;
  if (range && satisfies(version, range) === false) return false;
  const [major = 0, minor = 0] = parseVersion(pin ?? "") ?? [];
  if (!pin || name === "npm") return true;
  // Yarn 1 and the ones after it are two programs; any of the later ones installs the others' projects.
  if (name === "yarn") return major >= 2 === v[0] >= 2;
  return !before(name === "bun" ? `${major}.${minor}` : String(major));
}

/** What the project's own files say about the versions of `name` that can install it. */
function needsOf(
  name: PackageManager,
  pin: string | null,
  lock: string,
  root: string,
  read: (file: string) => string | null,
  pkg: Record<string, unknown> | null,
) {
  const needs: ManagerNeeds = { pin, only: null, atLeast: null, atMost: null, range: null };
  if (name === "pnpm") {
    const format = Number(/^lockfileVersion:\s*['"]?(\d+)/m.exec(lock)?.[1] ?? Number.NaN);
    needs.atMost = pnpmForLockfile(lock);
    needs.atLeast = format >= 9 ? "9" : format >= 6 ? "8" : null;
    const workspace = read(join(root, "pnpm-workspace.yaml"));
    if (workspace && /^catalogs?:/m.test(workspace)) needs.atLeast = "9.5";
    // Settings and no `packages`: the ones before stop with "packages field missing or empty".
    if (workspace && /^\w/m.test(workspace) && !/^packages:/m.test(workspace)) needs.atLeast = "10.5";
  } else if (name === "yarn") {
    if (/^__metadata:/m.test(lock)) needs.atLeast = "2";
    else if (/# yarn lockfile v1/.test(lock)) needs.atMost = "1";
  } else if (name === "bun" && read(join(root, "bun.lock")) !== null) needs.atLeast = "1.2";
  // A pinned version is right about its own project.
  const at = pin === null ? null : parseVersion(pin);
  if (at && needs.atLeast && compareVersions(at, parseVersion(needs.atLeast) ?? at) < 0) needs.atLeast = null;
  if (at && needs.atMost && at[0] > Number(needs.atMost)) needs.atMost = null;

  const object = (v: unknown) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});
  const wanted = [object(pkg?.devEngines).packageManager].flat().map(object);
  const dev = wanted.find((w) => w.name === name && w.onFail !== "warn" && w.onFail !== "ignore")?.version;
  // npm only warns about `engines`, unless the project makes it strict.
  const strict = name !== "npm" || /^engine-strict\s*=\s*true/m.test(read(join(root, ".npmrc")) ?? "");
  const range = dev ?? (strict ? object(pkg?.engines)[name] : undefined);
  if (typeof range === "string" && satisfies("1.0.0", range) !== null) needs.range = range;
  return needs;
}

/** The major to get when the project names no exact version: the first its range names, else its lockfile's. */
const majorFor = ({ atLeast, atMost, range }: ManagerNeeds): string | null => {
  const named = /\d+/.exec(range ?? "")?.[0] ?? atMost;
  return named !== null && atLeast !== null && Number(named) < Number.parseInt(atLeast, 10) ? String(Number.parseInt(atLeast, 10)) : named;
};
/** The version Inspa gets beside one that is too old: what the project names, else the major that first reads its files. */
const versionBeside = (name: PackageManager, version: string | null, { atLeast }: ManagerNeeds): string | null =>
  version ?? (atLeast === null ? null : name === "yarn" ? "4" : String(Number.parseInt(atLeast, 10)));

/** Which package manager the project in `dir` uses, and where its installs run. Never throws. */
export function detectPackageManager(dir: string, fs: WorkspaceFs = nodeWorkspaceFs): DetectedPackageManager {
  const project = detectProject(dir, fs);
  const name = project.packageManager;
  const source = project.packageManagerSource;
  const exists = (path: string) => safe(() => fs.exists(path), false);
  const manifest = (folder: string): Record<string, unknown> | null =>
    safe(() => {
      const text = fs.readFile(join(folder, "package.json"));
      const json: unknown = text === null ? null : JSON.parse(text);
      return typeof json === "object" && json !== null && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
    }, null);

  // `dir` and its parents up to the workspace root: the folders `detectProject` looked in.
  let version: string | null = null;
  let lockDir: string | null = null;
  let found: Array<readonly [string, PackageManager]> = [];
  for (let d = dir, i = 0; i < 64; d = dirname(d), i++) {
    const pkg = manifest(d);
    const field = typeof pkg?.packageManager === "string" ? pkg.packageManager.trim() : "";
    const m = /^(npm|pnpm|yarn|bun)@(\d[\w.-]*)/.exec(field);
    if (version === null && m && m[1] === name && m[2]) version = m[2];
    if (lockDir === null) {
      const here = LOCKFILES.filter(([file]) => exists(join(d, file)));
      if (here.length > 0) {
        lockDir = d;
        found = here;
      }
    }
    const top = pkg?.workspaces !== undefined || exists(join(d, "pnpm-workspace.yaml")) || exists(join(d, ".git"));
    if (top || dirname(d) === d) break;
  }

  const own = found.find(([, pm]) => pm === name);
  const lockfile = lockDir !== null && own ? join(lockDir, own[0]) : null;
  const managers = [...new Set(found.map(([, pm]) => pm))];
  const ambiguous =
    source === "lockfile" && lockDir !== null && managers.length > 1 ? { lockfiles: found.map(([file]) => join(lockDir, file)), managers, chosen: name } : null;

  const workspace = findWorkspace(dir, fs);
  // Not a monorepo: the lockfile may still sit above the app (a repo with the app in a subfolder).
  const root = workspace.single && lockfile !== null && manifest(dirname(lockfile)) ? dirname(lockfile) : workspace.root;

  const read = (file: string) => safe(() => fs.readFile(file), null);
  const lock = lockfile === null || lockfile.endsWith("bun.lockb") ? "" : (read(lockfile)?.slice(0, 400) ?? "");
  const needs = needsOf(name, version, lock, root, read, manifest(root));
  const fix = readInstallFix(root, name, read);
  if (fix?.version) needs.only = version = fix.version;
  // A missing Yarn is fetched as Yarn 1 unless the lockfile is a later one's.
  version ??= name === "yarn" && !needs.range ? needs.atLeast && "4" : majorFor(needs);
  let major = version === null ? null : Number.parseInt(version, 10);
  if (major === null && name === "yarn" && /# yarn lockfile v1/.test(lock)) major = 1;
  return { name, version, major: major !== null && Number.isFinite(major) ? major : null, source, root, lockfile, ambiguous, needs, flags: fix?.flags ?? [] };
}

// --- needs install? ----------------------------------------------------------------------------------

export interface InstallState {
  needed: boolean;
  /** Why: the packages were never installed, the lockfile changed since, or nothing to do. */
  reason: "no-node-modules" | "lockfile-newer" | "up-to-date";
  /** The folder the answer is about: the install root. */
  root: string;
}

/** Files a finished install leaves in node_modules; the newest one dates the install. */
const INSTALL_MARKERS = [".package-lock.json", ".modules.yaml", ".yarn-integrity", ".yarn-state.yml"];

const mtime = (path: string): number | null => safe(() => statSync(path).mtimeMs, null);

/** Does the project in `dir` need its packages installed, and why? Reads the real file system. */
export function installState(dir: string, fs: WorkspaceFs = nodeWorkspaceFs): InstallState {
  const pm = detectPackageManager(dir, fs);
  const modules = join(pm.root, "node_modules");
  const times = [mtime(modules), ...INSTALL_MARKERS.map((file) => mtime(join(modules, file)))];
  // Yarn Plug'n'Play installs no node_modules: its loader file is the install.
  if (times[0] === null) times.push(mtime(join(pm.root, ".pnp.cjs")));
  const installed = times.filter((t): t is number => t !== null);
  if (installed.length === 0) return { needed: true, reason: "no-node-modules", root: pm.root };
  const locked = pm.lockfile === null ? null : mtime(pm.lockfile);
  if (locked !== null && locked > Math.max(...installed)) return { needed: true, reason: "lockfile-newer", root: pm.root };
  return { needed: false, reason: "up-to-date", root: pm.root };
}

/** True when node_modules is missing or older than the lockfile. */
export function needsInstall(dir: string, fs: WorkspaceFs = nodeWorkspaceFs): boolean {
  return installState(dir, fs).needed;
}

// --- running a command -------------------------------------------------------------------------------

export interface SpawnLinesOptions {
  cwd?: string;
  /** The full environment of the command. */
  env?: NodeJS.ProcessEnv;
  /** Each output line (stdout and stderr), without ANSI codes. */
  onLine?: (line: string) => void;
  /** Kill it when it runs longer than this. */
  timeoutMs?: number;
  /** Kill it when it prints nothing for this long. */
  idleTimeoutMs?: number;
}

export interface SpawnLinesExit {
  /** Exit code; null when it was killed or could not be started. */
  code: number | null;
  /** Why it was killed by us, if it was. */
  stopped: "timeout" | "idle" | "killed" | null;
  /** Set when the command could not be started at all (not found, not executable). */
  spawnError: Error | null;
}

export interface SpawnedLines {
  pid: number | undefined;
  done: Promise<SpawnLinesExit>;
  /** Stop the command and everything it started. Resolves when it is gone. */
  kill(): Promise<SpawnLinesExit>;
}

/** Signal a whole process tree: the process group, or `taskkill /T` on Windows (as the dev server manager does). */
function signalTree(pid: number, signal: NodeJS.Signals): void {
  try {
    if (isWindows) spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      /* already gone */
    }
  }
}

function treeAlive(pid: number): boolean {
  if (isWindows) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Run `bin args` without a shell, in its own process group, and hand over its output line by line. */
export function spawnLines(bin: string, args: readonly string[], options: SpawnLinesOptions = {}): SpawnedLines {
  // A .cmd launcher (npm.cmd, pnpm.cmd) needs a shell on Windows; nothing else does.
  const viaShell = isWindows && !/\.exe$/i.test(bin);
  const spawnOptions: SpawnOptions = {
    cwd: options.cwd,
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWindows,
    shell: viaShell,
    windowsHide: true,
    env: options.env ?? process.env,
  };
  let child: ChildProcess;
  const after = Date.now();
  try {
    child = spawn(viaShell && /\s/.test(bin) ? `"${bin}"` : bin, [...args], spawnOptions);
  } catch (e) {
    const failed: SpawnLinesExit = { code: null, stopped: null, spawnError: e as Error };
    return { pid: undefined, done: Promise.resolve(failed), kill: () => Promise.resolve(failed) };
  }
  recordGroup(child, after, `command ${bin}`);

  let stopped: SpawnLinesExit["stopped"] = null;
  let spawnError: Error | null = null;
  let idle: NodeJS.Timeout | undefined;
  let killing: Promise<void> | undefined;
  const alive = () => child.exitCode === null && child.signalCode === null && spawnError === null;

  const killTree = (why: NonNullable<SpawnLinesExit["stopped"]>): Promise<void> => {
    killing ??= (async () => {
      const pid = child.pid;
      if (pid === undefined) return;
      if (alive()) stopped = why;
      signalTree(pid, "SIGTERM");
      const deadline = Date.now() + 2000;
      while ((alive() || treeAlive(pid)) && Date.now() < deadline) await sleep(20);
      if (alive() || treeAlive(pid)) signalTree(pid, "SIGKILL");
      for (let i = 0; i < 100 && (alive() || treeAlive(pid)); i++) await sleep(20);
    })();
    return killing;
  };

  const armIdle = () => {
    if (options.idleTimeoutMs === undefined) return;
    clearTimeout(idle);
    idle = setTimeout(() => void killTree("idle"), options.idleTimeoutMs);
  };
  const total = options.timeoutMs === undefined ? undefined : setTimeout(() => void killTree("timeout"), options.timeoutMs);
  armIdle();

  const read = (stream: NodeJS.ReadableStream | null) => {
    if (!stream) return;
    let rest = "";
    const emit = (raw: string) => options.onLine?.(stripAnsi(raw).replace(/\r/g, ""));
    stream.on("data", (buf: Buffer) => {
      armIdle();
      const parts = (rest + buf.toString()).split("\n");
      rest = parts.pop() ?? "";
      for (const part of parts) emit(part);
    });
    stream.on("end", () => {
      if (rest) emit(rest);
      rest = "";
    });
  };
  read(child.stdout);
  read(child.stderr);

  // Last resort: never leave the command running when this process exits.
  const onParentExit = () => child.pid !== undefined && signalTree(child.pid, "SIGKILL");
  process.once("exit", onParentExit);

  const done = new Promise<SpawnLinesExit>((resolve) => {
    const finish = () => {
      clearTimeout(idle);
      clearTimeout(total);
      process.off("exit", onParentExit);
      // Whatever the command left behind (a build script that outlived it) goes too.
      if (child.pid !== undefined && treeAlive(child.pid)) signalTree(child.pid, "SIGKILL");
      resolve({ code: stopped || spawnError ? null : child.exitCode, stopped, spawnError });
    };
    child.once("error", (e) => {
      spawnError = e;
      finish();
    });
    // "close" comes after the output ended. Don't wait long for it: a grandchild can hold the pipes open.
    child.once("exit", () => {
      const t = setTimeout(finish, 500);
      child.once("close", () => {
        clearTimeout(t);
        finish();
      });
    });
  });

  return {
    pid: child.pid,
    done,
    kill: async () => {
      await killTree("killed");
      return done;
    },
  };
}

// --- find or get the manager -------------------------------------------------------------------------

/** The app's own tools folder: `<configDir>/tools`. */
export function toolsDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(configDir(env), "tools");
}

function isRunnable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (!isWindows) accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function inFolder(folder: string, name: string, env: NodeJS.ProcessEnv): string | null {
  const exts = isWindows ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean) : [""];
  for (const ext of exts) {
    const path = join(folder, name + ext.toLowerCase());
    if (isRunnable(path)) return path;
  }
  return null;
}

const pathKey = (env: NodeJS.ProcessEnv): string => Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";

/** Absolute path of the executable `name` on the PATH of `env`, or null. */
export function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  for (const folder of (env[pathKey(env)] ?? "").split(delimiter)) {
    const hit = folder ? inFolder(folder, name, env) : null;
    if (hit) return hit;
  }
  return null;
}

export interface EnsureOptions {
  /** The project it is for: a version that can install it, asked in its install root, so a Corepack launcher answers for it. */
  project?: DetectedPackageManager;
  /** Where a missing manager goes. Default `<configDir>/tools`. */
  toolsDir?: string;
  /** The environment to search and to run with. Default `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** The folder of the Node in use: npm and Corepack are looked up there after PATH. null: PATH only. */
  nodeDir?: string | null;
  /** How long one command may take (a download included). Default 3 minutes. */
  timeoutMs?: number;
  /** What is happening, in plain words ("Getting pnpm"). */
  onStep?: (text: string) => void;
}

export type EnsureResult =
  | {
      ok: true;
      name: PackageManager;
      /** Absolute path of the executable to run. */
      bin: string;
      /** What `--version` printed, or null when it could not be asked. */
      version: string | null;
      /** "path": already on PATH. "node": next to the running Node. "private": in the app's tools folder. */
      source: "path" | "node" | "private";
      /** How the private copy is run or was fetched; null for the other sources. */
      via: "corepack" | "npm" | null;
      /** True when this call put it there. */
      installed: boolean;
      /** Variables every later run of the manager needs (PATH with its folder first, Corepack's settings). */
      env: Record<string, string>;
      log: string[];
    }
  | {
      ok: false;
      name: PackageManager;
      /** "needs-node": nothing to fetch it with. "offline": the download did not get through. */
      kind: "needs-node" | "offline" | "failed";
      /** What is wrong, in one sentence. */
      what: string;
      /** What to do about it. */
      fix: string;
      log: string[];
    };

const OFFLINE =
  /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ERR_SOCKET_TIMEOUT|getaddrinfo|socket hang up|network (?:connection|request)/i;

/** The registry package that holds a manager: Yarn 2+ is published as `@yarnpkg/cli-dist`. */
function registrySpec(name: PackageManager, version: string | null): string {
  if (name === "yarn") {
    const major = version === null ? 1 : Number.parseInt(version, 10);
    return major >= 2 ? `@yarnpkg/cli-dist@${version}` : `yarn@${version ?? "1"}`;
  }
  return `${name}@${version ?? "latest"}`;
}

/** The executable of a manager that `npm install --prefix <prefix>` put there, or null. */
function privateBin(name: PackageManager, prefix: string, env: NodeJS.ProcessEnv): string | null {
  if (name === "bun") {
    // The platform package carries the real executable; the `bun` package only links to it from a script.
    const scope = join(prefix, "node_modules", "@oven");
    for (const pkg of safe(() => readdirSync(scope), []).sort()) {
      const hit = inFolder(join(scope, pkg, "bin"), "bun", env);
      if (hit) return hit;
    }
    return null;
  }
  return inFolder(join(prefix, "node_modules", ".bin"), name, env);
}

/** Where `npm install --prefix` puts a manager: a version a project needs is kept beside the newest. */
const prefixOf = (tools: string, name: PackageManager, wanted: string | null): string => join(tools, wanted === null ? name : `${name}-${wanted}`);

/** Inspa's own copies of the project's manager that are on this computer, the one fetched for such a project first. */
export function ownManagers(pm: DetectedPackageManager, env: NodeJS.ProcessEnv = process.env): string[] {
  const tools = toolsDir(env);
  const wanted = versionBeside(pm.name, pm.version, pm.needs);
  const beside = wanted === null ? null : privateBin(pm.name, prefixOf(tools, pm.name, wanted), env);
  return [beside, inFolder(join(tools, "bin"), pm.name, env)].filter((bin) => bin !== null);
}

/** Put `name` in `folder`, running `bin`. Not there is no failure: the caller has `bin` itself. */
function linkInto(folder: string, name: PackageManager, bin: string): void {
  try {
    mkdirSync(folder, { recursive: true });
    const at = join(folder, isWindows ? `${name}.cmd` : name);
    rmSync(at, { force: true });
    // Making links needs a permission on Windows that people don't have.
    if (isWindows) writeFileSync(at, `@call "${bin}" %*\r\n`);
    else symlinkSync(bin, at);
  } catch {
    /* a read-only tools folder */
  }
}

/** Find the package manager's executable; get it into the app's own folder when it is missing. Never throws. */
export async function ensurePackageManager(name: PackageManager, options: EnsureOptions = {}): Promise<EnsureResult> {
  const baseEnv = options.env ?? process.env;
  const tools = options.toolsDir ?? toolsDir(baseEnv);
  const nodeDir = options.nodeDir === undefined ? dirname(process.execPath) : options.nodeDir;
  const timeoutMs = options.timeoutMs ?? 180_000;
  const { project } = options;
  let wanted = project?.version ?? null;
  const fits = (version: string): boolean => !project || fitsProject(project, version);
  const title = MANAGER_NAMES[name];
  const log: string[] = [];
  const step = (text: string) => {
    log.push(`# ${text}`);
    options.onStep?.(text);
  };

  const corepackEnv: Record<string, string> = {
    COREPACK_HOME: join(tools, "corepack"),
    COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
    // Corepack must not write a `packageManager` field into the project by itself.
    COREPACK_ENABLE_AUTO_PIN: "0",
  };
  const { COREPACK_HOME: _home, ...quietCorepack } = corepackEnv;
  /** The variables a run of `bin` needs: its folder (and Node's) first on PATH. */
  const envFor = (bin: string, extra: Record<string, string> = {}): Record<string, string> => {
    const key = pathKey(baseEnv);
    const folders = [dirname(bin), ...(nodeDir ? [nodeDir] : []), ...(baseEnv[key] ?? "").split(delimiter)];
    return { ...extra, [key]: [...new Set(folders.filter(Boolean))].join(delimiter) };
  };
  const run = async (bin: string, args: string[], env: Record<string, string>, cwd?: string) => {
    const out: string[] = [];
    log.push(`$ ${[bin, ...args].join(" ")}`);
    const exit = await spawnLines(bin, args, {
      cwd,
      env: { ...baseEnv, ...env },
      timeoutMs,
      onLine: (line) => {
        out.push(line);
        log.push(line);
      },
    }).done;
    if (exit.spawnError) log.push(`could not start: ${exit.spawnError.message}`);
    if (exit.stopped) log.push(`stopped: no answer within ${Math.round(timeoutMs / 1000)} seconds`);
    return { ok: exit.code === 0, out };
  };
  /** Ask the executable for its version; null when it does not answer with one. */
  const versionOf = async (bin: string, env: Record<string, string>): Promise<string | null> => {
    const cwd = project && existsSync(project.root) ? project.root : undefined;
    const { ok, out } = await run(bin, ["--version"], env, cwd);
    const line = ok ? out.map((l) => l.trim()).find((l) => /^v?\d+\.\d+/.test(l)) : undefined;
    return line ? line.replace(/^v/, "") : null;
  };
  const found = (
    bin: string,
    version: string | null,
    source: "path" | "node" | "private",
    via: "corepack" | "npm" | null,
    installed: boolean,
  ): EnsureResult => {
    if (via === "npm" && wanted === null) linkInto(join(tools, "bin"), name, bin);
    return {
      ok: true,
      name,
      bin,
      version,
      source,
      via,
      installed,
      // A launcher of the user's own keeps its own Corepack folder; only ours is pointed at the app's.
      env: envFor(bin, via === "corepack" ? corepackEnv : source === "private" ? {} : quietCorepack),
      log,
    };
  };

  try {
    // 1. Already on this computer.
    const npm = findOnPath("npm", baseEnv) ?? (nodeDir ? inFolder(nodeDir, "npm", baseEnv) : null);
    const onPath = findOnPath(name, baseEnv);
    const here = onPath ?? (name === "npm" ? npm : null);
    /** The computer's own, when it answers but isn't right for the project. */
    let theirs: EnsureResult | null = null;
    if (here) {
      const version = await versionOf(here, envFor(here, quietCorepack));
      const source = here === onPath ? "path" : "node";
      if (version !== null && fits(version)) return found(here, version, source, null, false);
      log.push(version === null ? `${here} did not answer --version` : `${here} is ${title} ${version}, which can't install this project`);
      if (version !== null) theirs = found(here, version, source, null, false);
      if (project) wanted = versionBeside(name, wanted, project.needs);
    }
    if (name === "npm" && !theirs) {
      return {
        ok: false,
        name,
        kind: "needs-node",
        what: "npm was not found on this computer. It comes with Node.js and cannot be installed without it.",
        fix: "Install Node.js from nodejs.org, then open the project again.",
        log,
      };
    }

    // 2. Already in the app's own folder, from an earlier run.
    // Corepack has no Bun, and runs the version a project pins, not one its files or its fix ask for.
    const viaCorepack = name !== "bun" && name !== "npm" && (wanted === null || (project?.needs.pin === wanted && !project.needs.only));
    const shim = () => (viaCorepack ? inFolder(join(tools, "bin"), name, baseEnv) : null);
    const prefix = prefixOf(tools, name, wanted);
    const earlier: Array<[string | null, "corepack" | "npm"]> = [
      [shim(), "corepack"],
      [privateBin(name, prefix, baseEnv), "npm"],
    ];
    for (const [bin, via] of earlier) {
      if (!bin) continue;
      const version = await versionOf(bin, envFor(bin, via === "corepack" ? corepackEnv : {}));
      if (version !== null && fits(version)) return found(bin, version, "private", via, false);
    }

    // 3. Get it, into the app's own folder.
    step(`Getting ${title}`);
    mkdirSync(tools, { recursive: true });
    const corepack = !viaCorepack ? null : (findOnPath("corepack", baseEnv) ?? (nodeDir ? inFolder(nodeDir, "corepack", baseEnv) : null));
    if (corepack) {
      const bin = join(tools, "bin");
      mkdirSync(bin, { recursive: true });
      const enabled = await run(corepack, ["enable", "--install-directory", bin, name], envFor(corepack, corepackEnv));
      const made = enabled.ok ? shim() : null;
      if (made) {
        // The first run downloads the version the project pins, into COREPACK_HOME.
        const version = await versionOf(made, envFor(made, corepackEnv));
        if (version !== null && fits(version)) return found(made, version, "private", "corepack", true);
      }
      log.push("Corepack could not provide it; trying the registry package instead.");
    }
    if (!npm) {
      return {
        ok: false,
        name,
        kind: "needs-node",
        what: `${title} is not on this computer, and getting it needs npm, which comes with Node.js.`,
        fix: `Install Node.js from nodejs.org (or install ${title} yourself), then open the project again.`,
        log,
      };
    }
    mkdirSync(prefix, { recursive: true });
    if (!existsSync(join(prefix, "package.json"))) writeFileSync(join(prefix, "package.json"), '{ "private": true }\n');
    const args = ["install", "--prefix", prefix, "--global=false", "--ignore-scripts", "--no-audit", "--no-fund", registrySpec(name, wanted)];
    const installed = await run(npm, args, envFor(npm), prefix);
    const bin = installed.ok ? privateBin(name, prefix, baseEnv) : null;
    if (bin) return found(bin, await versionOf(bin, envFor(bin)), "private", "npm", true);

    // One that is only too new for the lockfile still installs, just not the exact versions it names.
    if (theirs?.ok && project?.needs.atMost && Number.parseInt(theirs.version ?? "", 10) > Number(project.needs.atMost)) return theirs;
    if (OFFLINE.test(log.join("\n"))) {
      return {
        ok: false,
        name,
        kind: "offline",
        what: `${title}${wanted === null ? "" : ` ${wanted}`} could not be downloaded: this computer could not reach the package registry.`,
        fix: "Check the internet connection (and any VPN or proxy), then try again.",
        log,
      };
    }
  } catch (e) {
    log.push(`error: ${(e as Error).message}`);
  }
  return {
    ok: false,
    name,
    kind: "failed",
    what: `${title} is not on this computer and could not be set up automatically.`,
    fix: `Show the details to a developer on the team, or install ${title} yourself, then open the project again.`,
    log,
  };
}

export type { DetectFs };
