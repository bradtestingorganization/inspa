/**
 * Install a project's packages for the desktop app, with progress a designer can read (#1475).
 *
 * `runInstall({ dir, pm, bin, env })` runs the package manager's install in `dir` (the install root:
 * `detectPackageManager(dir).root`, the workspace root in a monorepo) and returns at once with an
 * `InstallRun`. Put together with ./package-manager.ts:
 *
 *     const pm = detectPackageManager(projectDir);
 *     const tool = await ensurePackageManager(pm.name, { version: pm.version, cwd: pm.root });
 *     if (tool.ok && needsInstall(projectDir)) {
 *       const run = runInstall({ dir: pm.root, pm: pm.name, bin: tool.bin, env: tool.env });
 *       for await (const step of run) show(step.text);          // "Getting 412 packages"
 *       const result = await run.result;                        // { ok, summary | cause, log }
 *     }
 *
 * Progress is structured, never the manager's raw output. A step (`InstallStep`) has
 * - `phase`: preparing, resolving, downloading, linking, building, then done or failed;
 * - `text`: one short line in plain words: "Working out which packages are needed", "Getting 412
 *   packages", "Putting the packages in place", "Building 3 packages", "Done in 48 s";
 * - `done` / `total`: package counts, where the manager prints them (pnpm's progress lines, npm's
 *   downloads, Yarn's and Bun's totals) or the lockfile gives them (npm, Yarn 1 on a first install);
 * - `lastLine`: the last line of output that says something (no blank lines, request logs, stack frames).
 * A new step is made when the phase, the text or a count changes; inside one phase at most every
 * 200 ms. `run.current()` is always the newest state, `run.steps()` all steps so far, and iterating the
 * run (`for await`) or `run.onStep` delivers them; the last step is `done` or `failed`.
 *
 * The full output is kept for a Details view: `run.log()` while it runs and `result.log` after, without
 * ANSI codes, with auth tokens and URL passwords blanked. Above `maxLogLines` the oldest lines go.
 *
 * A failed install names its cause (`result.cause`: `kind`, `what`, `fix`, `evidence`), from the output:
 * `registry-auth` (a private registry wants a token), `package-not-found`, `offline`, `node-version`
 * (and `scripts-not-approved`: npm 11 with the project's own `strict-allow-scripts`, below)
 * (through ../diagnose, which knows the engine errors of npm, pnpm and Yarn), `native-build` (a package's
 * build or install script failed), `disk-full`, `no-permission`, and, not from the output,
 * `manager-missing`, `timeout` (it ran too long or printed nothing for too long), `cancelled`
 * (`run.cancel()`), else `unknown` with the last lines. `diagnoseInstallFailure` is that mapping alone.
 * One non-zero exit counts as success: pnpm 10+ ending on ERR_PNPM_IGNORED_BUILDS has installed
 * everything and only skipped build scripts nobody approved; that is reported in `result.warnings`.
 *
 * After a successful install node_modules gets the current time, so `needsInstall` is false from then on
 * whatever order the manager wrote its files in.
 *
 * With the default arguments the project's lockfile is put back as it was: another version of npm writes it in its own
 * way, and opening a project must not change its files. npm refuses packages whose `peerDependencies` disagree
 * (ERESOLVE); such an install runs once more with `--force`, which still installs every peer (`--legacy-peer-deps`
 * leaves them out, and Create React App then fails to start).
 *
 * The install never asks anything (no stdin), and a run that hangs, is cancelled or outlives this
 * process is killed with its whole process tree.
 */
import { existsSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRedactor, diagnoseStartFailure, nodeProjectFiles } from "../diagnose/index.js";
import { MANAGER_NAMES, spawnLines, type PackageManager } from "./package-manager.js";

export type InstallPhase = "preparing" | "resolving" | "downloading" | "linking" | "building" | "done" | "failed";

export interface InstallStep {
  phase: InstallPhase;
  /** One short line in plain words. */
  text: string;
  /** Packages handled so far in this phase, when known. */
  done?: number;
  /** Packages in this phase, when known. */
  total?: number;
  /** The last output line that says something, or null before there is one. */
  lastLine: string | null;
  elapsedMs: number;
}

export type InstallFailureKind =
  | "offline"
  | "registry-auth"
  | "package-not-found"
  | "node-version"
  | "native-build"
  | "scripts-not-approved"
  | "nothing-installed"
  | "disk-full"
  | "no-permission"
  | "manager-missing"
  | "timeout"
  | "cancelled"
  | "unknown";

export interface InstallFailure {
  kind: InstallFailureKind;
  /** What went wrong, in one sentence. */
  what: string;
  /** What to do about it, written for someone who is not a developer. */
  fix: string;
  /** The output lines this rests on; for "unknown" the last lines of the output. */
  evidence: string[];
  /** registry-auth, package-not-found, native-build: the package, when the output names it. */
  packageName?: string;
  /** registry-auth, offline: the registry's host, when the output names it. */
  host?: string;
  /** node-version: the Node.js that ran and the one asked for, when the output says. */
  nodeVersion?: { current: string | null; required: string | null };
}

export type InstallResult =
  | { ok: true; durationMs: number; summary: string; added: number | null; warnings: string[]; exitCode: number; log: string[] }
  | { ok: false; durationMs: number; cause: InstallFailure; exitCode: number | null; log: string[] };

export interface InstallOptions {
  /** The folder to install in: `detectPackageManager(dir).root`. */
  dir: string;
  pm: PackageManager;
  /** The executable (`ensurePackageManager().bin`). Default: `pm`, looked up on PATH. */
  bin?: string;
  /** Arguments instead of `installArgs(pm)`. */
  args?: string[];
  /** Options after them (`detectPackageManager().flags`). */
  flags?: string[];
  /** Extra environment (`ensurePackageManager().env`). */
  env?: Record<string, string>;
  /** The whole install may take this long. Default 20 minutes. */
  timeoutMs?: number;
  /** It may print nothing for this long. Default 5 minutes. */
  idleTimeoutMs?: number;
  /** Output lines kept. Default 50,000. */
  maxLogLines?: number;
  /** The clock, for tests. */
  now?: () => number;
}

export interface InstallRun extends AsyncIterable<InstallStep> {
  /** Resolves when the install has ended, one way or the other. Never rejects. */
  result: Promise<InstallResult>;
  /** Stop the install and everything it started. */
  cancel(): Promise<InstallResult>;
  /** The newest state, `lastLine` included. */
  current(): InstallStep;
  steps(): InstallStep[];
  /** The full output so far, oldest line first. */
  log(): string[];
  /** Get each new step. Returns the unsubscribe function. */
  onStep(listener: (step: InstallStep) => void): () => void;
  pid: number | undefined;
}

/** The install command of each manager, in the form whose output `parseInstallLine` reads. */
export function installArgs(pm: PackageManager): string[] {
  // npm prints nothing but the last line unless asked: `info` adds its downloads and build scripts.
  if (pm === "npm") return ["install", "--no-audit", "--no-fund", "--loglevel=info"];
  if (pm === "pnpm") return ["install", "--reporter=append-only"];
  return ["install"];
}

const LOCKFILES: Readonly<Record<PackageManager, readonly string[]>> = {
  npm: ["package-lock.json", "npm-shrinkwrap.json"],
  pnpm: ["pnpm-lock.yaml"],
  yarn: ["yarn.lock"],
  bun: ["bun.lock", "bun.lockb"],
};

/** Remembers the lockfiles in `dir`; the returned function puts back the ones that changed. */
function keepLockfiles(dir: string, pm: PackageManager): () => void {
  const read = (file: string) => {
    try {
      return readFileSync(file);
    } catch {
      return null;
    }
  };
  const were = LOCKFILES[pm].map((f) => join(dir, f)).map((file) => ({ file, text: read(file) }));
  return () => {
    for (const { file, text } of were) {
      if (!text || read(file)?.equals(text)) continue;
      try {
        writeFileSync(file, text);
      } catch {
        /* read-only: the manager could not have changed it either */
      }
    }
  };
}

/** Settings that keep every manager quiet and non-interactive. */
const QUIET_ENV: Readonly<Record<string, string>> = {
  FORCE_COLOR: "0",
  npm_config_update_notifier: "false",
  npm_config_fund: "false",
  npm_config_audit: "false",
  // pnpm asks before it replaces a node_modules made by another manager; there is nobody to ask.
  npm_config_confirm_modules_purge: "false",
  pnpm_config_confirm_modules_purge: "false",
  COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
  COREPACK_ENABLE_AUTO_PIN: "0",
  ADBLOCK: "1",
  DISABLE_OPENCOLLECTIVE: "1",
};

const plural = (n: number, word = "package") => `${n} ${word}${n === 1 ? "" : "s"}`;

// --- reading the output ------------------------------------------------------------------------------

/** What the lines so far add up to. `parseInstallLine` updates it. */
export interface InstallProgress {
  phase: InstallPhase;
  done: number | null;
  total: number | null;
  /** Packages whose build scripts ran or have to run. */
  building: Set<string>;
  /** Downloads seen (npm prints one line per file). */
  fetched: Set<string>;
  /** Packages the manager says it added, from its summary line. */
  added: number | null;
  lastLine: string | null;
}

export function newInstallProgress(total: number | null = null): InstallProgress {
  return { phase: "preparing", done: null, total, building: new Set(), fetched: new Set(), added: null, lastLine: null };
}

const ORDER: InstallPhase[] = ["preparing", "resolving", "downloading", "linking", "building"];

/** Lines that say nothing to a reader: request logs, progress bars, stack frames, node-gyp's argument dumps. */
const NOISE = /^\s*$|^npm (?:http|info|verbose|silly|timing)\b|^\s*\++\s*$|^\s+at .+:\d+|gyp info|^npm notice|^\s*[{}[\]],?\s*$/;

/** Take one line of a manager's install output into `state`. Pure; knows npm, pnpm, Yarn 1, Yarn 2+ and Bun. */
export function parseInstallLine(pm: PackageManager, raw: string, state: InstallProgress): void {
  const line = raw.trim();
  if (!NOISE.test(raw)) state.lastLine = line;
  // A phase never goes back: managers print late lines of an earlier phase.
  const enter = (phase: InstallPhase) => {
    if (ORDER.indexOf(phase) > ORDER.indexOf(state.phase)) {
      state.phase = phase;
      state.done = null;
    }
  };
  let m: RegExpExecArray | null;

  if (pm === "npm") {
    if ((m = /^npm http (?:fetch GET \d+|cache) (\S+)/.exec(line))) {
      const url = (m[1] ?? "").replace(/^[^@]*@(?=https?:)|^@[^@]*@(?=https?:)/, "");
      if (/\.tgz$/.test(url)) {
        enter("downloading");
        state.fetched.add(url);
        if (state.phase === "downloading") state.done = state.fetched.size;
      } else enter("resolving");
    } else if ((m = /^npm info run (\S+) \S+ \S+ /.exec(line)) && !/\{ code: /.test(line)) {
      enter("building");
      state.building.add(m[1] ?? "");
    } else if ((m = /^added (\d+) packages?/.exec(line))) state.added = Number(m[1]);
    else if (/^up to date/.test(line)) state.added = 0;
    return;
  }

  if (pm === "pnpm") {
    if ((m = /^Progress: resolved (\d+), reused (\d+), downloaded (\d+), added (\d+)/.exec(line))) {
      if (state.total === null) {
        enter("resolving");
        if (state.phase === "resolving") state.done = Number(m[1]);
      } else {
        enter("downloading");
        if (state.phase === "downloading") state.done = Math.min(Number(m[4]), state.total);
      }
    } else if ((m = /^Packages: (?:-\d+ )?\+(\d+)/.exec(line))) {
      state.total = Number(m[1]);
      state.added = Number(m[1]);
      enter("downloading");
    } else if (/^Lockfile is up to date/.test(line)) enter("resolving");
    else if (/^Already up to date/.test(line)) state.added ??= 0;
    else if ((m = /^(\S+) (?:pre|post)?install\$ /.exec(line))) {
      enter("building");
      state.building.add(m[1] ?? "");
    }
    return;
  }

  if (pm === "yarn") {
    if ((m = /^\[\d\/\d\] (Resolving|Fetching|Linking|Building)/.exec(line))) {
      enter(({ Resolving: "resolving", Fetching: "downloading", Linking: "linking", Building: "building" } as const)[m[1] as "Resolving"]);
    } else if (/YN0000: ┌ Resolution step/.test(line)) enter("resolving");
    else if (/YN0000: ┌ Fetch step/.test(line)) enter("downloading");
    else if (/YN0000: ┌ Link step/.test(line)) enter("linking");
    else if ((m = /YN0013: │ (\d+) packages? (?:were added|can't be found)/.exec(line))) {
      state.total = Number(m[1]);
      state.added = Number(m[1]);
    } else if ((m = /YN0007: │ (\S+) must be built/.exec(line))) {
      enter("building");
      state.building.add(m[1] ?? "");
    }
    return;
  }

  // bun
  if (/^Resolving dependencies/.test(line)) enter("resolving");
  else if (/^Resolved, downloaded and extracted \[\d+\]/.test(line)) enter("downloading");
  else if ((m = /^(\d+) packages? installed/.exec(line))) {
    state.added = Number(m[1]);
    state.total = Number(m[1]);
    enter("linking");
  }
}

/** The plain-words line for a state. */
export function installText(state: InstallProgress): string {
  switch (state.phase) {
    case "preparing":
      return "Getting ready";
    case "resolving":
      return "Working out which packages are needed";
    case "downloading": {
      // With a total the sentence stays put and `done` / `total` carry the count.
      if (state.total !== null) return `Getting ${plural(state.total)}`;
      return state.done !== null && state.done > 0 ? `Getting packages (${state.done} so far)` : "Getting packages";
    }
    case "linking":
      return "Putting the packages in place";
    case "building":
      return state.building.size > 0 ? `Building ${plural(state.building.size)}` : "Building packages";
    default:
      return "";
  }
}

/** How many packages a first install will fetch, from the lockfile: npm and Yarn 1 print no total. */
export function lockfilePackageCount(dir: string, pm: PackageManager): number | null {
  try {
    if (pm === "npm") {
      const file = ["package-lock.json", "npm-shrinkwrap.json"].map((f) => join(dir, f)).find((f) => existsSync(f));
      if (!file) return null;
      const packages = (JSON.parse(readFileSync(file, "utf8")) as { packages?: Record<string, Record<string, unknown>> }).packages ?? {};
      const fits = (list: unknown, value: string) =>
        !Array.isArray(list) || list.includes(value) || (list.some((x) => String(x).startsWith("!")) && !list.includes(`!${value}`));
      // Packages for another system (esbuild ships one per platform) are in the lockfile but never fetched.
      const count = Object.entries(packages).filter(
        ([path, p]) => path.includes("node_modules/") && p.link !== true && fits(p.os, process.platform) && fits(p.cpu, process.arch),
      ).length;
      return count > 0 ? count : null;
    }
    if (pm === "yarn") {
      const text = readFileSync(join(dir, "yarn.lock"), "utf8");
      if (!/# yarn lockfile v1/.test(text.slice(0, 400))) return null;
      const count = text.split("\n").filter((l) => /^[^\s#].*:\s*$/.test(l)).length;
      return count > 0 ? count : null;
    }
  } catch {
    /* no lockfile, or not one we can read */
  }
  return null;
}

// --- why did it fail? --------------------------------------------------------------------------------

const AUTH =
  /\bE40[13]\b|fetch GET 40[13] |ERR_PNPM_FETCH_40[13]|ENEEDAUTH|authentication required|Unable to authenticate|authentication token|\b40[13] (?:Unauthorized|Forbidden)|Unauthorized - 401|Forbidden - 403|YN0041|^error: GET \S+ - 40[13]\b/im;
const NOT_FOUND =
  /\bE404\b|ERR_PNPM_FETCH_404|ERR_PNPM_NO_MATCHING_VERSION|Couldn't find package|is not in th(?:is|e npm) registry|YN0035|^error: GET \S+ - 404\b/im;
const OFFLINE =
  /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ERR_SOCKET_TIMEOUT|getaddrinfo|socket hang up|trouble with your network connection|ConnectionRefused|FailedToOpenSocket|network request .*failed/i;
const NODE_FATAL = /npm (?:ERR!|error) code EBADENGINE|The engine "node" is incompatible|ERR_PNPM_UNSUPPORTED_ENGINE/;
const BUILD =
  /gyp ERR!|node-pre-gyp|prebuild-install|ELIFECYCLE|YN0009|npm (?:ERR!|error) command failed|: Command failed\.|install: Failed|install script from .+ exited/i;
const DISK = /ENOSPC|no space left on device/i;
/**
 * npm 11+ (#1469): with its default `strict-allow-scripts=false` it runs every dependency's install scripts, as
 * npm 10 did, and only warns about the ones no `allowScripts` in package.json covers. Inspa leaves that warning
 * in the log and never approves anything (`npm install-scripts approve` writes into the project's package.json).
 * A project (or the user's own .npmrc) that turns `strict-allow-scripts` on makes the install fail instead; that
 * is the team's rule, so Inspa does not bypass it: it names the packages and says who can approve them.
 */
const STRICT_SCRIPTS = /ESTRICTALLOWSCRIPTS/;
const PERMISSION = /\bEACCES\b|\bEPERM\b|permission denied/i;

const SCRUB: ReadonlyArray<readonly [RegExp, string]> = [
  [/((?:_authToken|_auth|_password|npm_config__auth\w*|NPM_TOKEN|NODE_AUTH_TOKEN)\s*[=:]\s*)\S+/gi, "$1***"],
  [/(\/\/)[^/\s:@]+:[^/\s@]+@/g, "$1***@"],
  [/\b(?:npm_[A-Za-z0-9]{36}|gh[pousr]_[A-Za-z0-9]{36,})\b/g, "***"],
  [/(Bearer|Basic) [A-Za-z0-9+/._=-]{12,}/g, "$1 ***"],
];

const redactTokens = createRedactor();

/**
 * Blank auth tokens and URL passwords in a line of output: the package managers' own spellings above,
 * then every pattern of the one redactor (diagnose/redact.ts, #1575: bearer tokens, key prefixes, ...).
 */
export function scrubSecrets(line: string): string {
  return redactTokens(SCRUB.reduce((text, [pattern, to]) => text.replace(pattern, to), line));
}

const matching = (lines: string[], pattern: RegExp, max = 6): string[] => {
  const one = new RegExp(pattern.source, pattern.flags.replace(/[gm]/g, ""));
  return lines
    .filter((l) => one.test(l))
    .slice(0, max)
    .map((l) => l.trim());
};

function hostIn(lines: string[]): string | undefined {
  for (const line of lines) {
    const m = /https?:\/\/(?:[^/\s@]+@)?([^/\s:"']+)/.exec(line) ?? /(?:ENOTFOUND|EAI_AGAIN) ([\w.-]+)/.exec(line);
    if (m?.[1]) return m[1];
  }
  return undefined;
}

function packageIn(lines: string[]): string | undefined {
  for (const line of lines) {
    const m =
      /node_modules\/((?:@[^/\s]+\/)?[^/\s:'"]+)(?=[\s:'"]|$)(?!.*node_modules\/)/.exec(line) ??
      /YN0009: │ ((?:@[^/\s]+\/)?[^@\s]+)@/.exec(line) ??
      /install script from "([^"]+)"/.exec(line) ??
      /['"\s/](@[\w.-]+(?:\/|%2f)[\w.-]+)/i.exec(line);
    if (m?.[1]) return m[1].replace(/%2f/i, "/");
  }
  return undefined;
}

export interface InstallFailureInput {
  /** The install's output lines. */
  log: string[];
  exitCode: number | null;
  pm: PackageManager;
  /** The install root; the node-version cause reads `.nvmrc` and `engines` there. */
  dir?: string;
}

/** Say why an install failed, from its output. Pure apart from reading the project's Node version files. */
export function diagnoseInstallFailure(input: InstallFailureInput): InstallFailure {
  const lines = input.log.map(scrubSecrets);
  const text = lines.join("\n");
  const name = MANAGER_NAMES[input.pm];
  const askDev = "Show the details to a developer on the team.";

  if (AUTH.test(text)) {
    const evidence = matching(lines, AUTH);
    const host = hostIn(evidence) ?? hostIn(lines);
    const packageName = packageIn(evidence.filter((l) => /@/.test(l)));
    return {
      kind: "registry-auth",
      what: `This project uses private packages${packageName ? ` (${packageName})` : ""}, and ${host ? `the registry ${host}` : "their registry"} did not accept this computer's sign-in.`,
      fix: "Ask a developer on the team for an access token for the private registry (it usually goes in a file called .npmrc), then try again.",
      evidence,
      ...(packageName ? { packageName } : {}),
      ...(host ? { host } : {}),
    };
  }
  if (OFFLINE.test(text)) {
    const evidence = matching(lines, OFFLINE);
    const host = hostIn(evidence);
    return {
      kind: "offline",
      what: `The packages could not be downloaded: this computer could not reach the package registry${host ? ` (${host})` : ""}.`,
      fix: "Check the internet connection (and any VPN or proxy), then try again.",
      evidence,
      ...(host ? { host } : {}),
    };
  }
  if (NOT_FOUND.test(text)) {
    const evidence = matching(lines, NOT_FOUND);
    const packageName = packageIn(evidence) ?? packageIn(lines.filter((l) => /404|not in th|find package/i.test(l)));
    return {
      kind: "package-not-found",
      what: `The package registry does not have ${packageName ? `the package ${packageName}` : "one of the project's packages"}.`,
      fix: `${packageName?.startsWith("@") ? "Packages named like this are often private: the project may need an access token (in a file called .npmrc). " : ""}Ask a developer on the team.`,
      evidence,
      ...(packageName ? { packageName } : {}),
    };
  }
  if (NODE_FATAL.test(text)) {
    const found = input.dir === undefined ? null : diagnoseStartFailure({ output: text, exitCode: input.exitCode, files: nodeProjectFiles(input.dir) });
    const node = found?.kind === "wrong-node-version" ? (found.nodeVersion ?? null) : null;
    return {
      kind: "node-version",
      what: `This project needs a different version of Node.js${node?.required ? ` (${node.required})` : ""} than the one on this computer${node?.current ? ` (${node.current})` : ""}.`,
      fix: `Install Node.js ${node?.required ?? "in the version the project asks for"} from nodejs.org, restart Inspa, then try again.`,
      evidence: matching(lines, /EBADENGINE|engine "node" is incompatible|UNSUPPORTED_ENGINE|Required:|Actual:|wanted:|Expected version/),
      nodeVersion: { current: node?.current ?? null, required: node?.required ?? null },
    };
  }
  if (STRICT_SCRIPTS.test(text)) {
    const names = [...new Set(lines.map((l) => /^npm (?:ERR!|error)\s+((?:@[^/\s]+\/)?[^@\s]+)@\S+ \(/.exec(l.trim())?.[1]).filter((n): n is string => !!n))];
    return {
      kind: "scripts-not-approved",
      what: `This project only lets packages run set-up scripts that the team has approved, and ${names.length ? names.join(", ") : "some packages"} ${names.length === 1 ? "is" : "are"} not approved yet.`,
      fix: `Ask a developer on the team to approve ${names.length === 1 ? "it" : "them"} (npm install-scripts approve) and commit the change, then try again. Inspa does not change this setting for you.`,
      evidence: matching(lines, /ESTRICTALLOWSCRIPTS|install scripts not covered|^npm (?:ERR!|error)\s+\S+@\S+ \(/),
      ...(names[0] ? { packageName: names[0] } : {}),
    };
  }
  if (DISK.test(text)) {
    return {
      kind: "disk-full",
      what: "This computer ran out of disk space while installing the packages.",
      fix: "Free up some disk space, then try again.",
      evidence: matching(lines, DISK),
    };
  }
  if (BUILD.test(text)) {
    const evidence = matching(lines, BUILD);
    const packageName =
      packageIn(matching(lines, /npm (?:ERR!|error) path |: Command failed\.|install: Failed|YN0009|install script from/)) ?? packageIn(evidence);
    const native = /gyp|prebuild-install/.test(text);
    return {
      kind: "native-build",
      what: `${packageName ? `The package ${packageName}` : "One of the packages"} could not be built on this computer${native ? ": it has code that must be compiled here" : ": its install script failed"}.`,
      fix: native ? `Compiling needs build tools (on a Mac: the Xcode Command Line Tools) and a Node.js version the package supports. ${askDev}` : askDev,
      evidence,
      ...(packageName ? { packageName } : {}),
    };
  }
  if (PERMISSION.test(text)) {
    return {
      kind: "no-permission",
      what: "The install was not allowed to write some files in the project folder.",
      fix: `Check that the project folder is not read-only and not owned by another user. ${askDev}`,
      evidence: matching(lines, PERMISSION),
    };
  }
  const tail = lines.filter((l) => !NOISE.test(l)).slice(-20);
  return {
    kind: "unknown",
    what: `${name} stopped ${input.exitCode === null ? "" : `with exit code ${input.exitCode} `}before the packages were installed, and Inspa does not recognise why.`,
    fix: askDev,
    evidence: tail,
  };
}

/**
 * Did the install leave the packages behind? A manager that exits 0 without installing (a broken or stand-in
 * executable, QA of #1659) must not be reported as done. True when the project names no packages; else there must
 * be a node_modules folder, or Yarn Plug'n'Play's loader.
 */
export function packagesPresent(dir: string): boolean {
  let pkg: Record<string, unknown> = {};
  try {
    pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Record<string, unknown>;
  } catch {
    return true; // nothing to judge by
  }
  const named = ["dependencies", "devDependencies", "optionalDependencies"].some((k) => {
    const v = pkg[k];
    return typeof v === "object" && v !== null && Object.keys(v).length > 0;
  });
  if (!named && pkg.workspaces === undefined) return true;
  if (existsSync(join(dir, ".pnp.cjs"))) return true;
  try {
    return statSync(join(dir, "node_modules")).isDirectory();
  } catch {
    return false;
  }
}

/** pnpm 10+: everything is installed, only unapproved build scripts were skipped. Returns the packages, or null. */
function ignoredBuilds(lines: string[]): string[] | null {
  const text = lines.join("\n");
  if (!/ERR_PNPM_IGNORED_BUILDS/.test(text)) return null;
  if ((text.match(/ERR_PNPM_\w+/g) ?? []).some((code) => code !== "ERR_PNPM_IGNORED_BUILDS")) return null;
  return (/Ignored build scripts: (.+)/.exec(text)?.[1] ?? "")
    .split(/,\s*/)
    .map((s) => s.trim().replace(/\.$/, ""))
    .filter(Boolean);
}

// --- run it ------------------------------------------------------------------------------------------

/** Start the install. Returns at once; see the file header. */
export function runInstall(options: InstallOptions): InstallRun {
  const { pm } = options;
  const now = options.now ?? Date.now;
  const started = now();
  const maxLogLines = options.maxLogLines ?? 50_000;
  const timeoutMs = options.timeoutMs ?? 20 * 60_000;
  const idleTimeoutMs = options.idleTimeoutMs ?? 5 * 60_000;
  const bin = options.bin ?? pm;
  const args = [...(options.args ?? installArgs(pm)), ...(options.flags ?? [])];

  // The lockfile's count only holds for a first install: later ones fetch what changed.
  const fresh = !existsSync(join(options.dir, "node_modules"));
  const state = newInstallProgress(fresh ? lockfilePackageCount(options.dir, pm) : null);
  const log: string[] = [];
  const steps: InstallStep[] = [];
  const listeners = new Set<(step: InstallStep) => void>();
  let waiters: Array<() => void> = [];
  let finished = false;
  let lastEmit = Number.NEGATIVE_INFINITY;

  const snapshot = (phase: InstallPhase, text: string): InstallStep => ({
    phase,
    text,
    ...(state.done !== null && phase === state.phase ? { done: state.done } : {}),
    ...(state.total !== null && phase === "downloading" ? { total: state.total } : {}),
    lastLine: state.lastLine,
    elapsedMs: Math.max(0, now() - started),
  });
  const push = (step: InstallStep) => {
    steps.push(step);
    lastEmit = now();
    for (const l of [...listeners]) l(step);
    const wake = waiters;
    waiters = [];
    for (const w of wake) w();
  };
  const update = () => {
    const text = installText(state);
    const last = steps[steps.length - 1];
    if (last && last.text === text && (last.done ?? null) === (state.phase === last.phase ? state.done : null)) return;
    // Inside one phase only the counts move: don't flood.
    if (last && last.phase === state.phase && now() - lastEmit < 200) return;
    push(snapshot(state.phase, text));
  };
  update();

  const start = (withArgs: string[]) =>
    spawnLines(bin, withArgs, {
      cwd: options.dir,
      env: { ...process.env, ...QUIET_ENV, ...options.env },
      timeoutMs,
      idleTimeoutMs,
      onLine: (raw) => {
        const line = scrubSecrets(raw);
        log.push(line);
        if (log.length > maxLogLines) log.splice(0, log.length - maxLogLines);
        parseInstallLine(pm, line, state);
        update();
      },
    });
  const restoreLockfiles = options.args ? () => {} : keepLockfiles(options.dir, pm);
  let child = start(args);
  const done = child.done.then((exit) => {
    if (options.args || pm !== "npm" || exit.stopped || !exit.code || !log.some((l) => /^npm (?:ERR!|error) code ERESOLVE\b/.test(l))) return exit;
    log.length = 0;
    child = start([...args, "--force"]);
    return child.done;
  });

  const seconds = (ms: number) => Math.max(1, Math.round(ms / 1000));
  const result: Promise<InstallResult> = done.then((exit): InstallResult => {
    restoreLockfiles();
    const durationMs = Math.max(0, now() - started);
    const skipped = exit.code !== null && exit.code !== 0 ? ignoredBuilds(log) : null;
    let outcome: InstallResult;
    const name = MANAGER_NAMES[pm];
    if ((exit.code === 0 || skipped) && !packagesPresent(options.dir)) {
      outcome = {
        ok: false,
        durationMs,
        exitCode: exit.code,
        cause: {
          kind: "nothing-installed",
          what: `${name} said it finished, but the project's packages are not in the folder.`,
          fix: "Try again. If it happens again, show the details to a developer on the team: the package manager on this computer may be broken.",
          evidence: [
            `${bin} ${args.join(" ")} exited ${exit.code ?? "?"} and ${join(options.dir, "node_modules")} is missing`,
            ...(state.lastLine ? [state.lastLine] : []),
          ],
        },
        log: [...log],
      };
    } else if (exit.code === 0 || skipped) {
      const warnings = skipped
        ? [
            `pnpm did not run the build scripts of ${skipped.join(", ") || "some packages"}, because the project has not approved them. If something does not work, a developer can approve them with "pnpm approve-builds".`,
          ]
        : [];
      // Date the install: Bun and npm write the lockfile last, which would make it look newer than node_modules.
      try {
        // A date has whole milliseconds: this very one would be before a lockfile just put back.
        const at = new Date(Date.now() + 1);
        utimesSync(join(options.dir, "node_modules"), at, at);
      } catch {
        /* no node_modules (Yarn PnP, or nothing to install) */
      }
      outcome = { ok: true, durationMs, summary: `Done in ${seconds(durationMs)} s`, added: state.added, warnings, exitCode: exit.code ?? 0, log: [...log] };
    } else {
      let cause: InstallFailure;
      if (exit.spawnError) {
        cause = {
          kind: "manager-missing",
          what: `${name} could not be started on this computer.`,
          fix: `${name} has to be set up before the project's packages can be installed.`,
          evidence: [exit.spawnError.message],
        };
      } else if (exit.stopped === "killed") {
        cause = { kind: "cancelled", what: "The install was stopped.", fix: "Start it again when you are ready.", evidence: [] };
      } else if (exit.stopped) {
        const limit = exit.stopped === "idle" ? idleTimeoutMs : timeoutMs;
        cause = {
          kind: "timeout",
          what:
            exit.stopped === "idle"
              ? `The install stopped responding: ${name} printed nothing for ${seconds(limit)} seconds.`
              : `The install took longer than ${seconds(limit)} seconds and was stopped.`,
          fix: "Check the internet connection, then try again. If it happens again, show the details to a developer on the team.",
          evidence: state.lastLine ? [state.lastLine] : [],
        };
      } else cause = diagnoseInstallFailure({ log, exitCode: exit.code, pm, dir: options.dir });
      outcome = { ok: false, durationMs, cause, exitCode: exit.code, log: [...log] };
    }
    finished = true;
    push(snapshot(outcome.ok ? "done" : "failed", outcome.ok ? outcome.summary : outcome.cause.what));
    return outcome;
  });

  return {
    result,
    get pid() {
      return child.pid;
    },
    cancel: async () => {
      await child.kill();
      return result;
    },
    current: () => (finished ? (steps[steps.length - 1] as InstallStep) : snapshot(state.phase, installText(state))),
    steps: () => [...steps],
    log: () => [...log],
    onStep: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    [Symbol.asyncIterator](): AsyncIterator<InstallStep> {
      let i = 0;
      return {
        next: async (): Promise<IteratorResult<InstallStep>> => {
          while (i >= steps.length && !finished) await new Promise<void>((r) => waiters.push(r));
          const step = steps[i];
          if (step === undefined) return { value: undefined, done: true };
          i++;
          return { value: step, done: false };
        },
      };
    },
  };
}
