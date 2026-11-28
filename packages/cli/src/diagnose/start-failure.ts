/**
 * Why didn't the dev server start? (#1446)
 *
 * `diagnoseStartFailure({ output, exitCode, files })` reads what the dev command printed before it died
 * and a few files of the project, and says in plain language what went wrong and what to do about it.
 * Nothing is spawned, no network, no clock, and every file read goes through the injected
 * `ProjectFiles` (`nodeProjectFiles(dir)` in ./node-fs.ts is the real one, `memoryProjectFiles({...})`
 * the in-memory one). The only thing read from the process is its environment, for redaction, and only
 * when `env` is not passed. It never throws.
 *
 * Input (`StartFailureInput`):
 * - `output`: stdout and stderr of the dev command, as captured (ANSI colours are stripped here).
 * - `exitCode`: the exit code, or null when it was killed or timed out. Only used in the wording of
 *   `unknown`: some servers exit 0 on a fatal error (`next dev` on a busy port does).
 * - `files`: `readFile(relPath)` / `exists(relPath)`, paths relative to the project folder.
 *
 * Result (`StartFailureDiagnosis`):
 * - `kind`: one of the causes below, or "unknown".
 * - `what`: one sentence, what is wrong. `why`: how we know. `fix`: what to do, written for someone who
 *   is not a developer.
 * - `fixCommand`: the one command of the fix when there is one (`npm install`, `cp .env.example .env`,
 *   `docker compose up -d`), else null. Never run it without asking.
 * - `evidence`: the output lines the diagnosis rests on; for "unknown", the last 20 lines of the output.
 * - `variables`, `port`, `database`, `host`, `packageName`, `nodeVersion`: the facts behind the
 *   message, set for the kinds they belong to, for callers that want their own wording.
 *
 * A cause is stated only when it rests on the error that ended the command (`isTerminal`): its lines
 * must not call themselves a warning or a note, and no different error may follow them. Otherwise the
 * next cause is tried, and when none holds the answer is `unknown` with the last 20 lines. `lastError`
 * always carries the final error lines, so a caller can print them under any diagnosis.
 *
 * Causes, checked in this order (the first that matches and is terminal wins):
 * 1. `docker-not-running`: Docker's own words ("Cannot connect to the Docker daemon"), or the `docker`
 *    command is missing. With a compose file in the project the fix names `docker compose up -d`.
 * 2. `dependencies-missing`: "Cannot find module/package 'x'" for a package (not a relative file), or
 *    `sh: x: command not found` when node_modules is absent or `x` is one of the project's dependencies.
 *    The install command comes from `packageManager` in package.json, then the lockfile.
 * 3. `port-in-use`: EADDRINUSE, or Vite's "Port N is already in use". Vite's and Next's "port is in
 *    use, trying another one" is not a failure and is ignored.
 * 4. `missing-env`: the output says an environment variable is missing ("Invalid environment variables",
 *    Prisma's "Environment variable not found: X", "Missing ... environment variable: X", "X is not
 *    set"), or it names variables that `.env.example` lists and no env file defines next to
 *    "undefined", "required" or "missing". The variables are named; their values never are.
 * 5. `database-unreachable`: a refused or timed-out connection to a database port (5432 PostgreSQL,
 *    3306 MySQL, 27017 MongoDB, 6379 Redis, or the port of a database URL in the env files), Prisma's
 *    P1001 "Can't reach database server", a Mongo server-selection error, ioredis' refused connection,
 *    or a refused connection under a Drizzle query error. The kind stays `database-unreachable` when the
 *    project has a compose file that runs that database: we know the database is down, not that Docker
 *    is, so only the fix changes (start Docker, `docker compose up -d`).
 * 6. `wrong-node-version`: Vite's or Next's "You are using Node.js X ... is required", npm's
 *    EBADENGINE error, yarn's and pnpm's engine errors. Last, because Vite's line is only a warning on
 *    some versions and a later, more specific cause should win.
 *
 * Nothing is guessed: a refused connection to a port that is not a database's (an API on 8080), a
 * crash in the project's own code, or output we do not recognise comes back as `unknown` with the last
 * 20 lines.
 *
 * No message contains an env value. The texts are built from variable names, and every string that
 * leaves this module goes through the one redactor (./redact.ts, #1575): values of every env file of
 * the project and secrets of the environment become `<NAME>`, tokens and URL credentials `***`. Its
 * header lists what is deliberately left alone.
 *
 * The patterns were written against real output, recorded by provoking each failure in a throwaway app
 * (./fixtures/*.txt, listed with their expected kind in ./start-failure.test.ts).
 */

import { createRedactor } from "./redact.js";

/** The file reads `diagnoseStartFailure` needs. Paths are relative to the project folder. */
export interface ProjectFiles {
  /** UTF-8 contents of a file, or null when it does not exist or cannot be read. */
  readFile(relPath: string): string | null;
  /** True when a file or folder exists at `relPath`. */
  exists(relPath: string): boolean;
  /** The names in the project folder itself. Optional: the redactor uses it to find every `.env.*` file. */
  list?(): string[];
}

export type StartFailureKind =
  | "missing-env"
  | "database-unreachable"
  | "docker-not-running"
  | "port-in-use"
  | "dependencies-missing"
  | "wrong-node-version"
  | "unknown";

export type DatabaseEngine = "postgres" | "mysql" | "mongodb" | "redis";

export interface StartFailureInput {
  /** stdout + stderr of the dev command, as captured. */
  output: string;
  /** Exit code of the dev command; null when it was killed or timed out. */
  exitCode: number | null;
  /** The project folder's files. */
  files: ProjectFiles;
  /**
   * The environment the dev command ran with, for redaction only (./redact.ts): values of variables
   * whose name looks secret are taken out of every text returned. Default: `process.env`, which is what
   * a dev server Inspa starts inherits. Pass `{}` to leave the environment out.
   */
  env?: Record<string, string | undefined>;
}

export interface StartFailureDiagnosis {
  kind: StartFailureKind;
  /** What is wrong, in one sentence. */
  what: string;
  /** How we know. */
  why: string;
  /** What to do about it. */
  fix: string;
  /** The single command of the fix, when there is one. */
  fixCommand: string | null;
  /** The output lines this rests on; for "unknown" the last 20 lines of the output. */
  evidence: string[];
  /**
   * The last error the output holds (its message line and the few lines under it, without stack frames
   * and the package manager's own trailer), or the last lines when nothing reads as an error. Always
   * set, so a caller can show it next to any diagnosis: a wrong guess can then never hide the real error.
   */
  lastError: string[];
  /** missing-env: the variable names that are missing (never their values). */
  variables?: string[];
  /** port-in-use, database-unreachable: the port. */
  port?: number;
  /** database-unreachable: which database, when the port or the error says. */
  database?: DatabaseEngine;
  /** database-unreachable: the host the app tried. */
  host?: string;
  /** dependencies-missing: the package or command that was not found. */
  packageName?: string;
  /** wrong-node-version: the Node.js version that ran, and the one asked for, when the output says. */
  nodeVersion?: { current: string | null; required: string | null };
}

/** How many trailing lines an `unknown` diagnosis carries. */
export const UNKNOWN_TAIL_LINES = 20;

/** A `ProjectFiles` over an in-memory map of relative path to contents ("" for a folder). */
export function memoryProjectFiles(entries: Record<string, string>): ProjectFiles {
  const has = (p: string) => Object.prototype.hasOwnProperty.call(entries, p);
  return {
    readFile: (p) => (has(p) ? entries[p]! : null),
    exists: (p) => has(p) || Object.keys(entries).some((k) => k.startsWith(`${p}/`)),
    list: () => [...new Set(Object.keys(entries).map((k) => k.split("/")[0]!))],
  };
}

const ENV_FILES = [".env", ".env.local", ".env.development", ".env.development.local"];
const ENV_EXAMPLE_FILES = [".env.example", ".env.sample", ".env.template", ".env.dist", ".env.local.example"];
const COMPOSE_FILES = ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"];

const DB_NAMES: Record<DatabaseEngine, string> = {
  postgres: "PostgreSQL",
  mysql: "MySQL",
  mongodb: "MongoDB",
  redis: "Redis",
};
const DEFAULT_DB_PORTS: Record<number, DatabaseEngine> = {
  5432: "postgres",
  3306: "mysql",
  27017: "mongodb",
  6379: "redis",
};
const URL_SCHEMES: ReadonlyArray<readonly [RegExp, DatabaseEngine, number]> = [
  [/^postgres(?:ql)?:\/\//i, "postgres", 5432],
  [/^(?:mysql|mariadb):\/\//i, "mysql", 3306],
  [/^mongodb(?:\+srv)?:\/\//i, "mongodb", 27017],
  [/^rediss?:\/\//i, "redis", 6379],
];
const COMPOSE_IMAGES: Record<DatabaseEngine, RegExp> = {
  postgres: /image:\s*["']?[\w./-]*(?:postgres|postgis|timescale|pgvector)/i,
  mysql: /image:\s*["']?[\w./-]*(?:mysql|mariadb)/i,
  mongodb: /image:\s*["']?[\w./-]*mongo/i,
  redis: /image:\s*["']?[\w./-]*(?:redis|valkey)/i,
};
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0", "host.docker.internal"]);

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g");

function safeRead(files: ProjectFiles, path: string): string | null {
  try {
    return files.readFile(path);
  } catch {
    return null;
  }
}

function safeExists(files: ProjectFiles, path: string): boolean {
  try {
    return files.exists(path);
  } catch {
    return false;
  }
}

interface EnvEntry {
  name: string;
  value: string;
  file: string;
}

/** `NAME=value` lines of a dotenv file. Quotes around the value are dropped. */
function parseEnv(text: string, file: string): EnvEntry[] {
  const out: EnvEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2]!.trim();
    const quoted = /^(["'`])(.*)\1/.exec(value);
    if (quoted) value = quoted[2]!;
    else value = value.replace(/\s+#.*$/, "");
    out.push({ name: m[1]!, value, file });
  }
  return out;
}

interface Project {
  envFiles: string[];
  exampleFile: string | null;
  env: EnvEntry[];
  example: EnvEntry[];
  composeFile: string | null;
  compose: string;
  pkg: Record<string, unknown> | null;
  hasNodeModules: boolean;
  install: string;
  files: ProjectFiles;
}

function readProject(files: ProjectFiles): Project {
  const envFiles = ENV_FILES.filter((f) => safeRead(files, f) !== null);
  const env = envFiles.flatMap((f) => parseEnv(safeRead(files, f) ?? "", f));
  const exampleFile = ENV_EXAMPLE_FILES.find((f) => safeRead(files, f) !== null) ?? null;
  const example = exampleFile ? parseEnv(safeRead(files, exampleFile) ?? "", exampleFile) : [];
  const composeFile = COMPOSE_FILES.find((f) => safeRead(files, f) !== null) ?? null;
  let pkg: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(safeRead(files, "package.json") ?? "null");
    if (typeof parsed === "object" && parsed !== null) pkg = parsed as Record<string, unknown>;
  } catch {
    pkg = null;
  }
  return {
    envFiles,
    exampleFile,
    env,
    example,
    composeFile,
    compose: composeFile ? (safeRead(files, composeFile) ?? "") : "",
    pkg,
    hasNodeModules: safeExists(files, "node_modules"),
    install: installCommand(files, pkg),
    files,
  };
}

function installCommand(files: ProjectFiles, pkg: Record<string, unknown> | null): string {
  const field = typeof pkg?.packageManager === "string" ? pkg.packageManager : "";
  const named = /^(npm|pnpm|yarn|bun)@/.exec(field)?.[1];
  const manager =
    named ??
    (safeExists(files, "pnpm-lock.yaml")
      ? "pnpm"
      : safeExists(files, "yarn.lock")
        ? "yarn"
        : safeExists(files, "bun.lock") || safeExists(files, "bun.lockb")
          ? "bun"
          : "npm");
  return `${manager} install`;
}

function dependencyNames(pkg: Record<string, unknown> | null): Set<string> {
  const names = new Set<string>();
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    const deps = pkg?.[field];
    if (typeof deps === "object" && deps !== null) for (const name of Object.keys(deps)) names.add(name);
  }
  return names;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function list(names: string[]): string {
  return names.map((n) => `\`${n}\``).join(", ");
}

function linesMatching(lines: string[], re: RegExp, max = 3): string[] {
  const out: string[] = [];
  for (const line of lines) {
    if (re.test(line) && !out.includes(line.trim())) out.push(line.trim());
    if (out.length >= max) break;
  }
  return out;
}

type Partial_ = Omit<StartFailureDiagnosis, "lastError">;
type Diagnoser = (text: string, lines: string[], project: Project) => Partial_ | null;

// 1. Docker ---------------------------------------------------------------------------------------

const DOCKER_DOWN =
  /Cannot connect to the Docker daemon|Is the docker daemon running\?|docker daemon is not running|error during connect:.*(?:docker|pipe)|Docker Desktop is not running/i;
const DOCKER_MISSING =
  /(?:^|[\s:])(docker(?:-compose)?): (?:command )?not found|command not found: (docker(?:-compose)?)\b|'(docker(?:-compose)?)' is not recognized/im;

function diagnoseDocker(text: string, lines: string[], project: Project): Partial_ | null {
  const compose = project.composeFile;
  const up = compose ? "docker compose up -d" : null;
  if (DOCKER_DOWN.test(text)) {
    return {
      kind: "docker-not-running",
      what: "Docker is not running.",
      why: compose
        ? `The dev command tried to use Docker and Docker did not answer. This project starts its services with Docker (\`${compose}\`).`
        : "The dev command tried to use Docker and Docker did not answer.",
      fix: compose
        ? `Open Docker Desktop and wait until it says it is running. Then run \`${up}\` in the project folder and start again.`
        : "Open Docker Desktop, wait until it says it is running, then start again.",
      fixCommand: up,
      evidence: linesMatching(lines, DOCKER_DOWN),
    };
  }
  if (DOCKER_MISSING.test(text)) {
    return {
      kind: "docker-not-running",
      what: "Docker is not installed on this computer.",
      why: compose
        ? `The dev command runs \`docker\`, and that command was not found. This project starts its services with Docker (\`${compose}\`).`
        : "The dev command runs `docker`, and that command was not found.",
      fix: "Install Docker Desktop (docker.com), open it and wait until it says it is running, then start again.",
      fixCommand: null,
      evidence: linesMatching(lines, DOCKER_MISSING),
    };
  }
  return null;
}

// 2. Dependencies ---------------------------------------------------------------------------------

const MODULE_NOT_FOUND = /Cannot find (?:module|package) '([^']+)'/;
const COMMAND_NOT_FOUND =
  /(?:^|\s)(?:sh|bash|zsh|\/bin\/sh)(?:: line \d+)?: (?:\d+: )?([\w@./-]+): (?:command )?not found|command not found: ([\w@./-]+)|'([\w@./-]+)' is not recognized as an internal or external command|ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL.*Command "([^"]+)" not found/m;

/** `express` from `express/lib/x`, `@scope/pkg` from `@scope/pkg/x`; null for a file path or a Node built-in. */
function packageOf(specifier: string): string | null {
  if (/^(?:\.|\/|[A-Za-z]:[\\/]|file:|node:|#)/.test(specifier)) return null;
  const parts = specifier.split("/");
  const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
  return /^(?:@[\w.-]+\/)?[\w.-]+$/.test(name) ? name : null;
}

function diagnoseDependencies(text: string, lines: string[], project: Project): Partial_ | null {
  const installed = project.hasNodeModules;
  const never = `The project's packages were never installed: there is no \`node_modules\` folder.`;
  const fix = `Run \`${project.install}\` in the project folder, wait for it to finish, then start again.`;

  const mod = MODULE_NOT_FOUND.exec(text);
  const pkgName = mod ? packageOf(mod[1]!) : null;
  if (pkgName) {
    return {
      kind: "dependencies-missing",
      what: installed
        ? `The package \`${pkgName}\` is not installed.`
        : "The project's packages are not installed.",
      why: installed
        ? `The app needs \`${pkgName}\` and could not find it in \`node_modules\`. The installed packages are probably older than the code (someone added a package since the last install).`
        : `The app needs \`${pkgName}\` and could not find it. ${never}`,
      fix,
      fixCommand: project.install,
      evidence: linesMatching(lines, MODULE_NOT_FOUND),
      packageName: pkgName,
    };
  }

  const cmd = COMMAND_NOT_FOUND.exec(text);
  const command = cmd ? (cmd[1] ?? cmd[2] ?? cmd[3] ?? cmd[4] ?? null) : null;
  if (command && (!installed || dependencyNames(project.pkg).has(command))) {
    return {
      kind: "dependencies-missing",
      what: "The project's packages are not installed.",
      why: installed
        ? `The dev command runs \`${command}\`, which is one of the project's packages, and it was not found in \`node_modules\`.`
        : `The dev command runs \`${command}\`, and it was not found. ${never}`,
      fix,
      fixCommand: project.install,
      evidence: linesMatching(lines, COMMAND_NOT_FOUND),
      packageName: command,
    };
  }
  return null;
}

// 3. Port -----------------------------------------------------------------------------------------

const PORT_IN_USE = /EADDRINUSE[^\n]*?:(\d{2,5})\b|Port (\d{2,5}) is already in use/;

function diagnosePort(text: string, lines: string[]): Partial_ | null {
  const m = PORT_IN_USE.exec(text) ?? (/EADDRINUSE/.test(text) ? /\bport:? (\d{2,5})\b/.exec(text) : null);
  if (!m) return null;
  const port = Number(m[1] ?? m[2]);
  return {
    kind: "port-in-use",
    what: `Port ${port} is already in use.`,
    why: `The dev server needs port ${port}, and another program on this computer has it. Most often that is this same app, still running in another terminal window.`,
    fix: `Close the other copy (look for a terminal window that is still running this project), then start again. To see what is using the port, run \`lsof -i :${port}\`.`,
    fixCommand: null,
    evidence: linesMatching(lines, /EADDRINUSE|is already in use/),
    port,
  };
}

// 4. Env file -------------------------------------------------------------------------------------

const ENV_NAME = "[A-Z][A-Z0-9_]{2,}";
const ENV_NAMED: RegExp[] = [
  new RegExp(`Environment variable not found: (${ENV_NAME})`, "g"),
  new RegExp(
    `[Mm]issing(?: required)? (?:environment variable|env(?:ironment)? var(?:iable)?)s?:? ["'\`]?(${ENV_NAME})`,
    "g",
  ),
  new RegExp(
    `(?:environment variable|env var) ["'\`]?(${ENV_NAME})["'\`]? (?:is|was) (?:not set|not defined|missing|required|undefined)`,
    "gi",
  ),
  new RegExp(
    `\\b(${ENV_NAME})["'\`]? (?:is not set|is not defined in|must be set|environment variable is (?:not set|missing|required))`,
    "g",
  ),
];
const ENV_PHRASE = /Invalid environment variables|Missing (?:required )?environment variables?/i;
const ENV_ABSENT_WORDS = /\bundefined\b|\b[Rr]equired\b|\b[Mm]issing\b|not set|not found|not defined/;

function diagnoseEnv(text: string, lines: string[], project: Project): Partial_ | null {
  const named = new Set<string>();
  for (const re of ENV_NAMED) for (const m of text.matchAll(re)) named.add(m[1]!);

  const defined = new Set(project.env.filter((e) => e.value !== "").map((e) => e.name));
  const exampleNames = [...new Set(project.example.map((e) => e.name))];
  const undefinedInExample = exampleNames.filter((n) => !defined.has(n));
  const mentioned = undefinedInExample.filter((n) => new RegExp(`\\b${escapeRegExp(n)}\\b`).test(text));

  const explicit = named.size > 0 || ENV_PHRASE.test(text);
  const implied = mentioned.length > 0 && ENV_ABSENT_WORDS.test(text);
  if (!explicit && !implied) return null;

  // The variables to name: those the output names, else every one the example lists and nothing defines.
  const fromOutput = [...new Set([...named, ...mentioned])].filter((n) => !defined.has(n));
  const variables = fromOutput.length > 0 ? fromOutput : undefinedInExample;
  if (variables.length === 0) return null;

  const example = project.exampleFile;
  const hasEnvFile = project.envFiles.length > 0;
  const target = hasEnvFile ? project.envFiles[0]! : ".env";
  const evidence = linesMatching(
    lines,
    new RegExp(`${ENV_PHRASE.source}|Environment variable not found|${variables.map(escapeRegExp).join("|")}`, "i"),
    5,
  );
  const ask = "Ask a developer on the team for the real values: they are usually kept out of the repository.";

  if (!hasEnvFile && example) {
    return {
      kind: "missing-env",
      what: "This project needs a `.env` file, and it does not have one.",
      why: `The app stopped because these settings are missing: ${list(variables)}. \`${example}\` lists the settings the project needs, but there is no \`.env\` file in the project folder.`,
      fix: `Copy \`${example}\` to \`.env\` (\`cp ${example} .env\`), fill in the values, then start again. ${ask}`,
      fixCommand: `cp ${example} .env`,
      evidence,
      variables,
    };
  }
  return {
    kind: "missing-env",
    what: hasEnvFile
      ? `\`${target}\` is missing ${variables.length === 1 ? "a setting" : "some settings"} the app needs.`
      : "The app needs settings from a `.env` file, and the project does not have one.",
    why: `The app stopped because ${variables.length === 1 ? "this setting is" : "these settings are"} missing: ${list(variables)}.${example && hasEnvFile ? ` \`${example}\` lists ${variables.length === 1 ? "it" : "them"}, \`${target}\` does not set ${variables.length === 1 ? "it" : "them"}.` : ""}`,
    fix: hasEnvFile
      ? `Add ${list(variables)} to \`${target}\`, then start again. ${ask}`
      : `Create a file named \`.env\` in the project folder with a line for each of ${list(variables)}, then start again. ${ask}`,
    fixCommand: null,
    evidence,
    variables,
  };
}

// 5. Database -------------------------------------------------------------------------------------

interface DbUrl {
  name: string;
  engine: DatabaseEngine;
  port: number;
  fromEnvFile: boolean;
}

/** Database URLs in the env files and the example: which variable, which engine, which port. */
function databaseUrls(project: Project): DbUrl[] {
  const out: DbUrl[] = [];
  const add = (entries: EnvEntry[], fromEnvFile: boolean) => {
    for (const { name, value } of entries) {
      const scheme = URL_SCHEMES.find(([re]) => re.test(value));
      if (!scheme) continue;
      const afterAuth = value.replace(/^[a-z+]+:\/\/(?:[^@/]*@)?/i, "");
      const port = /^(?:\[[^\]]+\]|[^:/?,]+):(\d{2,5})/.exec(afterAuth)?.[1];
      out.push({ name, engine: scheme[1], port: port ? Number(port) : scheme[2], fromEnvFile });
    }
  };
  add(project.env, true);
  add(project.example, false);
  return out;
}

const CONNECT_FAILED = /connect (ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH) ([^\s,]+):(\d{2,5})\b/g;
const PRISMA_UNREACHABLE = /Can't reach database server at `([^`]+)`(?::`(\d+)`)?/;
const MONGO_SELECTION = /Mongo(?:ose)?ServerSelectionError/;
const IOREDIS_REFUSED = /\[ioredis\][^\n]*ECONNREFUSED/;
const DRIZZLE_QUERY = /DrizzleQueryError|Failed query:/;

function splitHostPort(target: string): { host: string; port: number | null } {
  const m = /^(.*):(\d{2,5})$/.exec(target);
  return m ? { host: m[1]!, port: Number(m[2]) } : { host: target, port: null };
}

function diagnoseDatabase(text: string, lines: string[], project: Project): Partial_ | null {
  const urls = databaseUrls(project);
  const engineOfPort = (port: number): DatabaseEngine | undefined =>
    urls.find((u) => u.port === port)?.engine ?? DEFAULT_DB_PORTS[port];

  let engine: DatabaseEngine | undefined;
  let host: string | undefined;
  let port: number | undefined;
  let evidenceRe: RegExp;

  const prisma = PRISMA_UNREACHABLE.exec(text);
  if (prisma) {
    const target = splitHostPort(prisma[2] ? `${prisma[1]}:${prisma[2]}` : prisma[1]!);
    host = target.host;
    port = target.port ?? undefined;
    engine = port !== undefined ? engineOfPort(port) : undefined;
    evidenceRe = /Can't reach database server/;
  } else {
    const attempts = [...text.matchAll(CONNECT_FAILED)].map((m) => ({ host: m[2]!, port: Number(m[3]) }));
    // Prefer the IPv4 / named attempt: "::1" and "127.0.0.1" are the same try, and the latter reads better.
    const pick = (list_: typeof attempts) => list_.find((a) => !a.host.includes(":")) ?? list_[0];
    const dbAttempt = pick(attempts.filter((a) => engineOfPort(a.port) !== undefined));
    if (dbAttempt) {
      ({ host, port } = dbAttempt);
      engine = engineOfPort(dbAttempt.port);
      evidenceRe = new RegExp(`connect E[A-Z]+ \\S+:${dbAttempt.port}\\b`);
    } else if (MONGO_SELECTION.test(text)) {
      engine = "mongodb";
      const attempt = pick(attempts);
      host = attempt?.host;
      port = attempt?.port;
      evidenceRe = MONGO_SELECTION;
    } else if (IOREDIS_REFUSED.test(text)) {
      engine = "redis";
      evidenceRe = IOREDIS_REFUSED;
    } else if (DRIZZLE_QUERY.test(text) && (attempts.length > 0 || /ECONNREFUSED/.test(text))) {
      const attempt = pick(attempts);
      host = attempt?.host;
      port = attempt?.port;
      evidenceRe = /DrizzleQueryError|ECONNREFUSED/;
    } else {
      return null;
    }
  }

  const name = engine ? DB_NAMES[engine] : "the database";
  const aName = engine ? `the ${DB_NAMES[engine]} database` : "the database";
  const where = host !== undefined ? (port !== undefined ? `${host}:${port}` : host) : null;
  const local = host === undefined || LOCAL_HOSTS.has(host);
  const variable =
    urls.find((u) => u.fromEnvFile && (engine ? u.engine === engine : true))?.name ??
    urls.find((u) => (engine ? u.engine === engine : true))?.name ??
    null;
  const compose = project.composeFile;
  const composeRunsIt = compose !== null && (engine ? COMPOSE_IMAGES[engine].test(project.compose) : false);
  const base: Pick<Partial_, "kind" | "evidence" | "port" | "database" | "host"> = {
    kind: "database-unreachable",
    evidence: linesMatching(lines, evidenceRe),
    ...(port !== undefined ? { port } : {}),
    ...(engine ? { database: engine } : {}),
    ...(host !== undefined ? { host } : {}),
  };
  const tried = where ? `The app tried to connect to ${name} at ${where} and nothing answered.` : `The app tried to connect to ${name} and nothing answered.`;

  if (!local) {
    return {
      ...base,
      what: `The app cannot reach ${aName}.`,
      why: `${tried} That address is not on this computer.`,
      fix: `Check that you are online and on the team's VPN if it uses one${variable ? `, and that the address in \`${variable}\` is the right one` : ""}. Then start again.`,
      fixCommand: null,
    };
  }
  if (composeRunsIt) {
    return {
      ...base,
      what: `${engine ? DB_NAMES[engine] : "The database"} is not running.`,
      why: `${tried} This project runs ${name} in Docker (\`${compose}\`), and it is not up.`,
      fix: "Open Docker Desktop and wait until it says it is running. Then run `docker compose up -d` in the project folder and start again.",
      fixCommand: "docker compose up -d",
    };
  }
  return {
    ...base,
    what: `${engine ? DB_NAMES[engine] : "The database"} is not running.`,
    why: `${tried} The app expects ${aName} on this computer.`,
    fix: compose
      ? `Start ${name}. The project has a \`${compose}\`, so \`docker compose up -d\` may be how the team does it: ask a developer if you are not sure. Then start again.`
      : `Start ${name} on this computer, then start again. If you do not know how this project runs its database, ask a developer on the team${variable ? ` (the address comes from \`${variable}\`)` : ""}.`,
    fixCommand: null,
  };
}

// 6. Node version ---------------------------------------------------------------------------------

const NODE_VITE = /You are using Node\.js (\d[\w.-]*)\. Vite requires Node\.js version (.+?)\. Please upgrade/;
const NODE_NEXT = /You are using Node\.js (\d[\w.-]*)\. For Next\.js, Node\.js version "?(.+?)"? is required/;
const NODE_YARN = /The engine "node" is incompatible with this module\. Expected version "([^"]+)"\. Got "([^"]+)"/;
const NODE_NPM = /npm (?:ERR!|error) code EBADENGINE/;
const NODE_PNPM = /ERR_PNPM_UNSUPPORTED_ENGINE/;

function wantedNode(project: Project): string | null {
  for (const f of [".nvmrc", ".node-version"]) {
    const v = safeRead(project.files, f)?.trim().split(/\s+/)[0];
    if (v) return v.replace(/^v/, "");
  }
  const engines = project.pkg?.engines;
  if (typeof engines === "object" && engines !== null) {
    const node = (engines as Record<string, unknown>).node;
    if (typeof node === "string" && node.trim()) return node.trim();
  }
  return null;
}

function diagnoseNode(text: string, lines: string[], project: Project): Partial_ | null {
  const vite = NODE_VITE.exec(text);
  const next = NODE_NEXT.exec(text);
  const yarn = NODE_YARN.exec(text);
  if (!vite && !next && !yarn && !NODE_NPM.test(text) && !NODE_PNPM.test(text)) return null;
  const tool = vite ? "Vite" : next ? "Next.js" : null;
  // npm and pnpm print the versions as JSON-ish objects: `Required: {"node":">=20"}`, `node: 'v18.1.0'`.
  const current =
    (vite ?? next)?.[1] ?? yarn?.[2] ?? /(?:actual|current):?\s*\{[^}]*?"?node"?:\s*["']v?([^"']+)["']/i.exec(text)?.[1] ?? null;
  const required =
    (vite ?? next)?.[2] ?? yarn?.[1] ?? /(?:required|wanted):?\s*\{[^}]*?"?node"?:\s*["']([^"']+)["']/i.exec(text)?.[1] ?? null;

  const wanted = wantedNode(project);
  const need = wanted ?? required;
  return {
    kind: "wrong-node-version",
    what: current
      ? `This project needs a newer Node.js than the one installed (${current}).`
      : "This project needs a different Node.js version than the one installed.",
    why: `${tool ?? "The project"} ${required ? `requires Node.js ${required}` : "requires a different Node.js version"}${current ? `, and this computer ran it with Node.js ${current}` : ""}.${wanted ? ` The project asks for Node.js ${wanted}.` : ""}`,
    fix: `Install Node.js ${need ?? "in the version the project asks for"} from nodejs.org (or \`nvm install\` if you use nvm), open a new terminal window, then start again.`,
    fixCommand: null,
    evidence: linesMatching(lines, /You are using Node\.js|engine "node" is incompatible|EBADENGINE|UNSUPPORTED_ENGINE/),
    nodeVersion: { current, required: need },
  };
}

// -------------------------------------------------------------------------------------------------

// Which error ended it? ----------------------------------------------------------------------------

/** Lines that are never the error itself: stack frames, the package manager's trailer, the script echo, blanks. */
const NOISE =
  /^\s*$|^\s+at .+|^npm (?:error|ERR!)|^\s*ELIFECYCLE|^error Command failed with exit code|^info Visit https:\/\/yarnpkg|^Node\.js v\d|^> |^\s*\^+\s*$|^\s*[{}[\]],?\s*$/;
/** A line that starts an error: `TypeError: ...`, `error: ...`, `✖ ...`, `[ERROR] ...`. */
const FATAL =
  /^(?:Uncaught\s+)?(?:\[[^\]]+\]\s*)?(?:[A-Za-z_$][\w$.]*)?(?:Error|Exception)(?:\s*\[[^\]]+\])?:|^(?:error|fatal|panic|failed)\b\s*[:!-]|^(?:✖|❌|⨯|×)\s|^\[?(?:ERROR|FATAL)\]?[:\s]|^thrown: /;
/** A line that says of itself it is not fatal. */
const SOFT = /^(?:\[?(?:warn(?:ing)?|info|debug|notice|hint|note|deprecat\w*|skip\w*)\]?\b|\(node:\d+\) \w*Warning)/i;

const isFatal = (line: string) => !NOISE.test(line) && !SOFT.test(line.trim()) && FATAL.test(line.trim());

/**
 * The last error in the output: its first line and what stands under it (not stack frames, not the
 * package manager's trailer), at most `max` lines. When no line reads as an error, the last lines.
 */
function lastErrorLines(lines: string[], max = 6): string[] {
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (isFatal(lines[i]!)) {
      start = i;
      break;
    }
  }
  const kept = lines.filter((l, i) => i >= start && !NOISE.test(l)).map((l) => l.replace(/\s+$/, ""));
  return start >= 0 ? kept.slice(0, max) : kept.slice(-max);
}

/**
 * Does the diagnosis rest on the error that ended the dev command? It does not when its lines say of
 * themselves they are warnings or notes, or when a different error follows them: `warn: SENTRY_DSN is
 * not set` printed before a `TypeError` is not why the app stopped. A later error is "the same one" when
 * the same diagnoser reads the same cause from it alone (Zod's list, then the `Error:` that throws it),
 * or when it is a known end of that cause (`FOLLOWS`).
 */
/** Errors that are the known end of a cause, not a different one: ioredis gives up after its refused connections. */
const FOLLOWS: Partial<Record<StartFailureKind, RegExp>> = {
  "database-unreachable": /MaxRetriesPerRequestError|PrismaClientInitializationError|MongooseServerSelectionError|MongoServerSelectionError/,
};

function isTerminal(found: Partial_, diagnose: Diagnoser, lines: string[], project: Project): boolean {
  const evidence = new Set(found.evidence.map((l) => l.trim()));
  let last = -1;
  lines.forEach((l, i) => {
    if (evidence.has(l.trim())) last = i;
  });
  if (last < 0) return true; // nothing to place: the cause was read from the text as a whole
  if (found.evidence.every((l) => SOFT.test(l.trim()))) return false;
  for (let i = last + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!isFatal(line) || evidence.has(line.trim())) continue;
    if (diagnose(line, [line], project)?.kind === found.kind || FOLLOWS[found.kind]?.test(line)) continue;
    return false;
  }
  return true;
}

/**
 * The tool's own statement that this Node.js is too old ("You are using Node.js 18. Vite requires ...").
 * It is printed as a notice and the crash that follows is some missing API (`crypto.hash is not a
 * function`), so it is the one cause that is accepted although another error follows it. npm's
 * EBADENGINE is not such a statement: it has to be the terminal error like every other cause.
 */
const NODE_STATEMENT = /You are using Node\.js \d[\w.-]*\. (?:Vite requires|For Next\.js)/;

/** Say why the dev server did not start. No spawn, no network, no clock; see the file header. */
export function diagnoseStartFailure(input: StartFailureInput): StartFailureDiagnosis {
  const text = String(input.output ?? "")
    .replace(ANSI, "")
    .replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  const project = readProject(input.files);
  const redact = createRedactor({ files: input.files, env: input.env ?? process.env });
  const redactLines = (list: string[]) => (list.length ? redact(list.join("\n")).split("\n") : []);

  // In order; the first cause that rests on the error that ended the command wins.
  const diagnosers: Diagnoser[] = [diagnoseDocker, diagnoseDependencies, diagnosePort, diagnoseEnv, diagnoseDatabase, diagnoseNode];
  let found: Partial_ | null = null;
  for (const diagnose of diagnosers) {
    const candidate = diagnose(text, lines, project);
    if (!candidate) continue;
    const stated = candidate.kind === "wrong-node-version" && candidate.evidence.some((l) => NODE_STATEMENT.test(l));
    if (stated || isTerminal(candidate, diagnose, lines, project)) {
      found = candidate;
      break;
    }
  }

  const result = found ?? unknown(text, input.exitCode);
  return {
    ...result,
    what: redact(result.what),
    why: redact(result.why),
    fix: redact(result.fix),
    evidence: redactLines(result.evidence),
    lastError: redactLines(lastErrorLines(lines)),
  };
}

function unknown(text: string, exitCode: number | null): Partial_ {
  const tail = text.replace(/\s+$/, "").split("\n").slice(-UNKNOWN_TAIL_LINES);
  const printed = tail.some((l) => l.trim() !== "");
  const how = exitCode === null ? "It stopped" : `It exited with code ${exitCode}`;
  return {
    kind: "unknown",
    what: "The dev server stopped before it was ready, and Inspa does not recognise why.",
    why: printed ? `${how}. The last lines it printed are below.` : `${how} without printing anything.`,
    fix: "Show these lines to a developer on the team, or run the project's dev command in a terminal to see everything it prints.",
    fixCommand: null,
    evidence: printed ? tail : [],
  };
}
