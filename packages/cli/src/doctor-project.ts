/**
 * `inspa doctor`: the checks about the project in this folder (#1444). Read only and quick: files are
 * read, the expected port is asked who holds it, git answers three local questions (with
 * `--no-optional-locks`), every command bounded by ./doctor-exec.ts. Nothing is installed, started or written.
 *
 * Each check reuses what `inspa` itself runs, so doctor says what `inspa` would do:
 * - `monorepo`: which app `inspa` would open (`resolveApp`, ./workspace/pick.ts), and how to choose another.
 * - `framework`: `detectProject` (./detect), with the installed React version.
 * - `source`: the old `vite-plugin` check. Ok with the plugin; ok without it when zero-config mode covers
 *   this framework, build and React version (./doctor-support.ts, the table https://inspa.app/docs/cli.html prints); a warning
 *   naming `inspa init` otherwise. The line says both modes.
 * - `inspa-packages`: `inspa` and `@inspa/*` installed, and at one version.
 * - `package-manager`: `detectPackageManager` (./launcher/package-manager.ts), on PATH, matching the lockfiles.
 * - `dependencies`: `installState`: node_modules there, installed by the project's manager (its markers,
 *   {@link INSTALL_MARKERS}), and not older than the lockfile or package.json.
 * - `dev-script` and `dev-port`: the command `inspa` would run and the port it expects, and whether
 *   who holds it, decided by `findRunningDevServer` (./attach/find.ts) as `inspa` decides. `--deep` also starts it.
 * - `framing`: what is seen in the config that commonly stops the canvas: framing headers, a base path or
 *   asset prefix, a custom server.
 * - `git`: `gitPreflight` (./launcher/git-preflight.ts, which never runs the macOS git stub), then the
 *   repository, uncommitted changes and the remote hand-off pushes to (its host only: a URL may hold a token).
 * - `old-name`: `findLegacySetup` (./legacy-project.ts): files still under the name before Inspa.
 *
 * Everything outside the process goes through {@link ProjectDoctorDeps}; tests pass fakes.
 */
import { basename, dirname, join, relative } from "node:path";
import { statSync } from "node:fs";
import { checkGit, checkVitePlugin, type DoctorDeps, type ExecResult } from "@inspa/core";
import { PASS_URL_HINT } from "./attach/connect.js";
import { findRunningDevServer, type FindResult } from "./attach/find.js";
import { platformOwnerLookup } from "./attach/owner.js";
import { devCommand } from "./attach/start.js";
import { TIMED_OUT, type BoundedRunner } from "./doctor-exec.js";
import { detectProject, LOCKFILES, type DetectedProject, type PackageManager } from "./detect/index.js";
import { createRedactor } from "./diagnose/redact.js";
import type { DoctorLine } from "./doctor-devserver.js";
import { describeSupport, findSupport, supportLabel, supportVariant, UNTESTED, type ModeSupport } from "./doctor-support.js";
import { gitPreflight, machineDeps, type GitPreflight } from "./launcher/git-preflight.js";
import { detectPackageManager, findOnPath, installState, MANAGER_NAMES, type InstallState } from "./launcher/package-manager.js";
import { findLegacySetup, type LegacySetupFinding } from "./legacy-project.js";
import { listApps, nodeWorkspaceFs, type WorkspaceApp, type WorkspaceFs } from "./workspace/index.js";
import { PickError, rememberedAppsPath, resolveApp, rootIsApp } from "./workspace/pick.js";

export interface ProjectDoctorDeps {
  fs: WorkspaceFs;
  env: Record<string, string | undefined>;
  /** Run a command within doctor's bounds (./doctor-exec.ts): null when it is not installed, `TIMED_OUT` when it did not answer. */
  run: BoundedRunner["run"];
  /** Whole seconds a command may take, for "did not answer in N s". */
  commandSeconds: number;
  /** Names of the commands that did not answer in time so far. */
  timedOut(): string[];
  installState(dir: string): InstallState;
  /** Which managers' install markers are in `<root>/node_modules` (or `.pnp.cjs`), with the newest marker's time. */
  installedBy(root: string): { managers: PackageManager[]; newestMs: number | null };
  /** Modification time of a file, or null. */
  mtime(path: string): number | null;
  /** Where an executable is on PATH, or null. */
  onPath(name: string): string | null;
  /** Who answers at the project's expected port (`findRunningDevServer`), or null when it did not answer in time. */
  findServer(project: DetectedProject): Promise<FindResult | null>;
  legacy(dir: string): LegacySetupFinding[];
  gitPreflight(dir: string): Promise<GitPreflight>;
  /** The running CLI's version ("0.0.0" in a checkout: not compared). */
  cliVersion: string;
  /** The monorepo "last chosen app" file (default: the per-user one). */
  rememberedFile?: string;
}

/** Looking up who holds the dev port takes at most this long. */
export const PORT_PROBE_MS = 600;

const mtimeOf = (path: string): number | null => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
};

/** Files only one manager's install writes into node_modules (Bun writes none it alone owns: never compared). */
export const INSTALL_MARKERS: ReadonlyArray<readonly [string, PackageManager]> = [
  ["node_modules/.package-lock.json", "npm"],
  ["node_modules/.modules.yaml", "pnpm"],
  ["node_modules/.pnpm", "pnpm"],
  ["node_modules/.yarn-integrity", "yarn"],
  ["node_modules/.yarn-state.yml", "yarn"],
  [".pnp.cjs", "yarn"],
];

export function nodeInstalledBy(root: string): { managers: PackageManager[]; newestMs: number | null } {
  const found = INSTALL_MARKERS.flatMap(([rel, pm]) => {
    const t = mtimeOf(join(root, rel));
    return t === null ? [] : [{ pm, t }];
  });
  return { managers: [...new Set(found.map((f) => f.pm))], newestMs: found.length ? Math.max(...found.map((f) => f.t)) : null };
}

export function nodeProjectDoctorDeps(runner: BoundedRunner, env: Record<string, string | undefined>, cliVersion: string, deadline: number = Date.now() + PORT_PROBE_MS): ProjectDoctorDeps {
  return {
    fs: nodeWorkspaceFs,
    env,
    run: runner.run,
    commandSeconds: runner.seconds,
    timedOut: runner.timedOut,
    installState: (dir) => installState(dir, nodeWorkspaceFs),
    installedBy: nodeInstalledBy,
    mtime: mtimeOf,
    onPath: (name) => findOnPath(name, env as NodeJS.ProcessEnv),
    findServer: (project) => {
      const ms = Math.max(200, Math.min(PORT_PROBE_MS, deadline - Date.now()));
      const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), ms).unref());
      const port = project.port;
      // lsof (who listens, and in which folder) runs within doctor's bounds too.
      const giveUp = Date.now() + ms;
      const owners = platformOwnerLookup(process.platform, async (command, args) => {
        // lsof stops when this probe gives up, not later: the runner kills it at the probe's own deadline.
        const r = await runner.run(command, args, undefined, { timeoutMs: giveUp - Date.now() });
        return r === null || r === TIMED_OUT ? null : r.stdout;
      });
      const found = findRunningDevServer(project, { ...(port ? { ports: [port] } : {}), timeoutMs: ms - 100, owners }).catch(() => null);
      return Promise.race([found, timeout]);
    },
    legacy: findLegacySetup,
    // The launcher's check, its commands run within doctor's bounds.
    gitPreflight: (dir) =>
      gitPreflight(dir, {
        ...machineDeps(env),
        exec: async (file, args, childEnv) => {
          const r = await runner.run(file, args, undefined, { env: childEnv });
          if (r === null) return { code: null, stdout: "", stderr: "", notFound: true };
          return { code: r === TIMED_OUT ? null : r.code, stdout: r.stdout, stderr: r.stderr, notFound: false };
        },
      }),
    cliVersion,
  };
}

/** What the project checks found out, for `--json`'s `project` and for the dev server check. */
export interface ProjectSummary {
  dir: string;
  framework: DetectedProject["framework"];
  variant: string | null;
  react: string | null;
  packageManager: PackageManager;
  devCommand: string | null;
  port: number | null;
  support: { plugin: ModeSupport; zeroConfig: ModeSupport; fixture: string | null } | null;
}

export interface ProjectChecks {
  lines: DoctorLine[];
  /** Null when a monorepo's app could not be picked: the per-app checks did not run. */
  project: ProjectSummary | null;
}

const ok = (id: string, message: string): DoctorLine => ({ id, ok: true, message }) as DoctorLine;
const warn = (id: string, message: string, fix?: string): DoctorLine => ({ id, ok: false, severity: "warning", message, ...(fix ? { fix } : {}) }) as DoctorLine;
const problem = (id: string, message: string, fix?: string): DoctorLine => ({ id, ok: false, severity: "error", message, ...(fix ? { fix } : {}) }) as DoctorLine;

const safe = <T>(read: () => T, fallback: T): T => {
  try {
    return read();
  } catch {
    return fallback;
  }
};

function readJson(fs: WorkspaceFs, path: string): Record<string, unknown> | null {
  return safe(() => {
    const text = fs.readFile(path);
    const v: unknown = text === null ? null : JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  }, null);
}

/** The installed version of `pkg`, looked up from `dir` towards the root, or null. */
export function installedVersion(fs: WorkspaceFs, dir: string, pkg: string): string | null {
  for (let d = dir, i = 0; i < 64; d = dirname(d), i++) {
    const v = readJson(fs, join(d, "node_modules", pkg, "package.json"))?.version;
    if (typeof v === "string") return v;
    if (dirname(d) === d) break;
  }
  return null;
}

const installCmd = (pm: PackageManager) => `${pm} install`;
const addCmd = (pm: PackageManager, spec: string) => (pm === "npm" ? `npm install -D ${spec}` : `${pm} add -D ${spec}`);

// --- monorepo ---------------------------------------------------------------------------------------

function checkMonorepo(cwd: string, app: string | undefined, deps: ProjectDoctorDeps): { line: DoctorLine | null; dir: string | null; app: WorkspaceApp | null } {
  const { fs } = deps;
  let r: ReturnType<typeof resolveApp>;
  try {
    r = resolveApp({ cwd, app, fs, file: deps.rememberedFile ?? rememberedAppsPath(deps.env) });
  } catch (e) {
    if (e instanceof PickError) return { line: problem("monorepo", e.message.split("\n")[0]!, e.message.split("\n").slice(1).join(" ").trim() || undefined), dir: null, app: null };
    throw e;
  }
  if (r.workspace.single) return { line: null, dir: r.kind === "dir" ? r.dir : cwd, app: r.kind === "dir" ? r.app : null };
  const apps = r.kind === "choose" ? r.apps : listApps(r.workspace, fs).filter((a) => a.path !== "." || rootIsApp(a, fs));
  const names = apps.map((a) => a.name).join(", ");
  if (r.kind === "choose") {
    const last = r.remembered;
    return {
      line: warn(
        "monorepo",
        `Monorepo with ${apps.length} apps (${names}): \`inspa\` here asks which one to open${last ? `, offering ${last.name} (chosen last time)` : ""}.` +
          (last ? ` The checks below are for ${last.name}.` : " The app checks below are skipped."),
        `Pick one up front with \`inspa --app <name>\`; \`inspa doctor --app <name>\` checks that app.`,
      ),
      dir: last?.dir ?? null,
      app: last,
    };
  }
  const how = { cwd: "the folder you are in", flag: "named by --app", inside: "you are inside it", only: "the only app" }[r.how];
  const label = r.app ? `${r.app.name} (${r.app.path})` : relative(r.workspace.root, r.dir) || ".";
  const others = apps.filter((a) => a.dir !== r.dir).map((a) => a.name);
  const choose = others.length ? ` Other apps: ${others.join(", ")}; \`inspa --app <name>\` opens one of them.` : "";
  return { line: ok("monorepo", `Monorepo: \`inspa\` would open ${label}, ${how}.${choose}`), dir: r.dir, app: r.app };
}

// --- framework and source ---------------------------------------------------------------------------

function checkFramework(project: DetectedProject, react: string | null): DoctorLine {
  if (project.framework === "unknown" && project.reason === "package.json is not a valid JSON object") {
    return problem("framework", `package.json in ${project.dir} is not valid JSON, so nothing can read it (npm, your dev server, Inspa).`, "Fix the JSON in package.json: a missing comma or quote is the usual cause.");
  }
  if (project.framework === "unknown") {
    return warn("framework", `Inspa can't tell what kind of app is in ${project.dir}: ${project.reason ?? "no known framework"}.`, `Run \`inspa doctor\` in your app's folder, or ${PASS_URL_HINT}.`);
  }
  const label = supportLabel(project.framework, supportVariant(project));
  if (!react) return warn("framework", `Framework: ${label}, but no React was found in package.json or node_modules.`, "Inspa edits React apps: add react to the app's dependencies.");
  return ok("framework", `Framework: ${label}, React ${react}.`);
}

/** Core's checks over doctor's file reads; `answers` are the command results they may ask for. */
function coreDeps(fs: WorkspaceFs, env: Record<string, string | undefined>, answers: Record<string, ExecResult | null> = {}): DoctorDeps {
  return {
    nodeVersion: process.versions.node,
    env,
    exec: (cmd, args) => answers[[cmd, ...args].join(" ")] ?? null,
    readFile: (p) => safe(() => fs.readFile(p), null) ?? undefined,
    resolvePackage: () => false,
  };
}

/** The Inspa package a configured build plugin imports. */
const pluginPackage = (viaPluginMessage: string) => (viaPluginMessage.includes("withInspa") ? "@inspa/next" : "@inspa/vite-plugin");

function checkSource(
  project: DetectedProject,
  react: string | null,
  pm: PackageManager,
  deps: ProjectDoctorDeps,
): { line: DoctorLine; plugin: ModeSupport; zeroConfig: ModeSupport; fixture: string | null; configured: boolean; imported: string | null } {
  const row = findSupport(project.framework, supportVariant(project), react);
  const plugin = row?.plugin ?? UNTESTED;
  const zeroConfig = row?.zeroConfig ?? UNTESTED;
  const fixture = row?.fixture ?? null;
  const viaPlugin = checkVitePlugin(project.dir, coreDeps(deps.fs, deps.env));
  const configured = viaPlugin.ok;
  const imported = configured ? pluginPackage(viaPlugin.message) : null;
  const modes = `Plugin mode: ${describeSupport(plugin)}. Zero-config mode: ${describeSupport(zeroConfig)}.`;
  const proof = fixture ? ` (compat fixture \`${fixture}\`)` : "";
  const result = (line: DoctorLine) => ({ line, plugin, zeroConfig, fixture, configured, imported });
  if (project.framework === "unknown") return result(warn("source", `Source: not checked, the framework is unknown. ${modes}`));
  if (imported && installedVersion(deps.fs, project.dir, imported) === null) {
    // The config imports it and it is not there: the dev server fails on that import.
    return result(problem("source", `Source: ${viaPlugin.message}, but ${imported} is not installed, so the dev server can't load the config.`, `Run \`${addCmd(pm, imported)}\`.`));
  }
  if (configured) {
    const message = `Source: ${viaPlugin.message}. ${modes}${proof}`;
    const bad = plugin.status === "known-failing" || plugin.status === "unsupported";
    return result(bad ? warn("source", message, plugin.ticket ? `Follow #${plugin.ticket}.` : undefined) : ok("source", message));
  }
  const initFix = plugin.status === "no-plugin" ? undefined : "Run `inspa init` to add the build plugin, which reads every element's source while your app compiles.";
  if (zeroConfig.status === "supported") return result(ok("source", `Source: no Inspa plugin, none needed: Inspa reads element sources at runtime. ${modes}${proof}`));
  const why =
    zeroConfig.status === "untested"
      ? "Inspa has not been tested without its plugin on this setup"
      : zeroConfig.status === "partial"
        ? "without the plugin Inspa reads element sources at runtime, with a limit"
        : "Inspa can't read element sources at runtime on this setup";
  const fix = initFix ?? (zeroConfig.ticket ? `There is no plugin for this bundler yet; follow #${zeroConfig.ticket}.` : undefined);
  return result(warn("source", `Source: no Inspa plugin, and ${why}. ${modes}${proof}`, fix));
}

// --- Inspa packages ---------------------------------------------------------------------------------

function checkInspaPackages(dir: string, root: string, pm: PackageManager, imported: string | null, deps: ProjectDoctorDeps): DoctorLine {
  const { fs } = deps;
  // Declared in package.json, or imported by the build config.
  const declared = new Set<string>(imported ? [imported] : []);
  for (const d of new Set([dir, root])) {
    const pkg = readJson(fs, join(d, "package.json"));
    for (const field of ["dependencies", "devDependencies"]) {
      const deps = pkg?.[field];
      if (deps && typeof deps === "object") for (const name of Object.keys(deps)) if (name === "inspa" || name.startsWith("@inspa/")) declared.add(name);
    }
  }
  if (!declared.size) return ok("inspa-packages", "Inspa packages: none in this project (zero-config mode needs none).");
  const missing = [...declared].filter((n) => installedVersion(fs, dir, n) === null);
  if (missing.length) {
    const inConfig = missing.filter((n) => n === imported);
    const text = `Inspa packages: ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} ${inConfig.length ? "used by the build config" : "in package.json"} but not installed.`;
    return inConfig.length ? problem("inspa-packages", text, `Run \`${addCmd(pm, missing.join(" "))}\`.`) : warn("inspa-packages", text, `Run \`${installCmd(pm)}\`.`);
  }
  const versions = [...declared].map((n) => [n, installedVersion(fs, dir, n)!] as const);
  const running = deps.cliVersion !== "0.0.0" ? deps.cliVersion : null;
  const all = new Set([...versions.map(([, v]) => v), ...(running ? [running] : [])]);
  const list = versions.map(([n, v]) => `${n} ${v}`).join(", ");
  if (all.size <= 1) return ok("inspa-packages", `Inspa packages: ${list}${running ? `, the same as this inspa` : ""}.`);
  const target = running ?? [...all].sort().at(-1)!;
  const behind = versions.filter(([, v]) => v !== target).map(([n]) => `${n}@${target}`);
  return warn(
    "inspa-packages",
    `Inspa packages at different versions: ${list}${running ? `, and this inspa is ${running}` : ""}.`,
    `Install one version of each: \`${addCmd(pm, behind.join(" "))}\`.`,
  );
}

// --- package manager and dependencies ---------------------------------------------------------------

function checkPackageManager(dir: string, deps: ProjectDoctorDeps): { line: DoctorLine; pm: PackageManager; root: string } {
  const pm = detectPackageManager(dir, deps.fs);
  const name = MANAGER_NAMES[pm.name];
  const result = (line: DoctorLine) => ({ line, pm: pm.name, root: pm.root });
  const from = { packageManager: "package.json's packageManager field", lockfile: `its lockfile, ${pm.lockfile ? relative(pm.root, pm.lockfile) || pm.lockfile : ""}`, default: "no lockfile, so npm" }[pm.source];
  const at = deps.onPath(pm.name);
  if (!at) {
    const fix = pm.name === "npm" ? "Install Node.js from https://nodejs.org, which comes with npm." : pm.name === "bun" ? "Install Bun from https://bun.sh." : `Run \`corepack enable\` (Corepack comes with Node.js), or \`npm install -g ${pm.name}\`.`;
    return result(problem("package-manager", `Package manager: ${name} (from ${from}), but ${pm.name} is not installed.`, fix));
  }
  const version = pm.version ? ` ${pm.version}` : "";
  if (pm.ambiguous) {
    const files = pm.ambiguous.lockfiles.map((f) => relative(pm.root, f) || f).join(", ");
    return result(warn("package-manager", `Package manager: ${name}${version}, but lockfiles of ${pm.ambiguous.managers.join(" and ")} are side by side (${files}).`, `Delete the lockfile of the manager you don't use, so everyone installs the same way.`));
  }
  if (pm.source === "packageManager" && !pm.lockfile) {
    const other = LOCKFILES.find(([file]) => safe(() => deps.fs.exists(join(pm.root, file)), false));
    if (other) return result(warn("package-manager", `Package manager: package.json names ${name}${version}, but the lockfile is ${other[0]} (${other[1]}).`, `Use one: run \`${installCmd(pm.name)}\` to write ${name}'s lockfile and delete ${other[0]}, or fix the packageManager field.`));
  }
  return result(ok("package-manager", `Package manager: ${name}${version} (from ${from}), installed at ${at}.`));
}

function checkDependencies(dir: string, pm: PackageManager, deps: ProjectDoctorDeps): DoctorLine | null {
  if (!readJson(deps.fs, join(dir, "package.json"))) return null;
  const s = deps.installState(dir);
  const fix = `Run \`${installCmd(pm)}\` in ${s.root}.`;
  if (s.reason === "no-node-modules") return problem("dependencies", `Dependencies are not installed (no node_modules in ${s.root}).`, fix);
  // Installed by another manager than the project's: its lockfile was not followed (#1444 acceptance).
  const by = deps.installedBy(s.root);
  if (by.managers.length && !by.managers.includes(pm) && pm !== "bun") {
    const names = by.managers.map((m) => MANAGER_NAMES[m]).join(" and ");
    return warn(
      "dependencies",
      `Dependencies in ${s.root} were installed with ${names}, but this project uses ${MANAGER_NAMES[pm]}, so its lockfile was not followed.`,
      `Delete node_modules and run \`${installCmd(pm)}\` in ${s.root}.`,
    );
  }
  if (s.reason === "lockfile-newer") return warn("dependencies", "Dependencies may be out of date: the lockfile changed after the last install.", fix);
  const manifest = deps.mtime(join(dir, "package.json"));
  const installed = by.newestMs ?? deps.mtime(join(s.root, "node_modules"));
  if (manifest !== null && installed !== null && manifest > installed + 1000) {
    return warn("dependencies", "Dependencies may be out of date: package.json changed after the last install.", fix);
  }
  return ok("dependencies", `Dependencies installed in ${s.root} with ${MANAGER_NAMES[pm]}, not older than the lockfile or package.json.`);
}

// --- dev server -------------------------------------------------------------------------------------

const PORT_SOURCES = { script: "set in the dev script", env: "from PORT in a .env file", config: "set in the config", default: "the framework's default" } as const;

function devCommandLine(project: DetectedProject, app: WorkspaceApp | null): string | null {
  if (app && (!project.devScript || app.dir !== project.dir)) return app.devCommand;
  if (!project.devScript) return app?.devCommand ?? null;
  const { command, args } = devCommand(project.packageManager, project.devScript.name);
  return [command, ...args].join(" ");
}

function checkDevScript(project: DetectedProject, command: string | null): DoctorLine {
  if (!command) {
    return warn(
      "dev-script",
      'Dev script: package.json has no "dev", "start", "develop" or "serve" script that runs a dev server.',
      `Add one, or ${PASS_URL_HINT}: \`inspa --url http://localhost:${project.port ?? 3000}\`.`,
    );
  }
  const runs = project.devScript ? ` (runs \`${project.devScript.command}\`)` : "";
  const port = project.port ? `, expected at http://localhost:${project.port} (${PORT_SOURCES[project.portSource ?? "default"]})` : ", on a port Inspa can't tell";
  return ok("dev-script", `Dev script: \`${command}\`${runs}${port}.`);
}

async function checkDevPort(project: DetectedProject, command: string | null, deps: ProjectDoctorDeps): Promise<DoctorLine | null> {
  if (!project.port) return null;
  const port = project.port;
  const found = await deps.findServer(project);
  if (found === null) return warn("dev-port", `Port ${port}: could not tell in time who is answering there.`, `Run \`inspa\` and it checks again, or ${PASS_URL_HINT}.`);
  if (found.server) {
    return ok("dev-port", `Port ${port}: this app's dev server is running at ${found.server.url}, so \`inspa\` attaches to it (and leaves it running).`);
  }
  // The same decision `inspa` makes (planDevServer → findRunningDevServer): a server that is not this app's is not used.
  const other = found.checked.find((c) => c.verdict === "other-project" || c.verdict === "inspa" || c.verdict === "not-html");
  if (other) {
    const who = other.pid ? ` (process ${other.pid}${other.cwd ? `, running in ${other.cwd}` : ""})` : "";
    return warn(
      "dev-port",
      `Port ${port} is taken by something that is not this app${who}: ${other.reason}`,
      `\`inspa\` won't use it and starts ${command ? `\`${command}\`` : "your dev server"}, which then needs another port (Vite and Next.js take the next free one; Create React App asks). Stop the other server to keep ${port}.`,
    );
  }
  return ok("dev-port", `Port ${port}: nothing is answering yet, so \`inspa\` starts ${command ? `\`${command}\`` : "your dev server"} and stops it when you quit.`);
}

// --- framing ----------------------------------------------------------------------------------------

const MIDDLEWARE = ["middleware.ts", "middleware.js", "src/middleware.ts", "src/middleware.js"];
const SERVER_FILES = ["server.js", "server.mjs", "server.cjs", "server.ts"];
const CUSTOM_SERVER = /(?:^|[\s;&|])(?:node|tsx|ts-node|ts-node-dev|nodemon|babel-node|bun)\s+(?:--?\S+\s+)*\S+\.(?:[mc]?[jt]s)\b/;

function checkFraming(project: DetectedProject, configured: boolean, deps: ProjectDoctorDeps): DoctorLine | null {
  if (project.framework === "unknown") return null;
  const read = (rel: string) => safe(() => deps.fs.readFile(join(project.dir, rel)), null);
  const config = project.configFile ? safe(() => deps.fs.readFile(project.configFile!), null) : null;
  const configName = project.configFile ? relative(project.dir, project.configFile) : "";
  const found: string[] = [];
  const fixes: string[] = [];

  const headerFiles: string[] = [];
  const sources: [string, string | null][] = [[configName, config], ["index.html", read("index.html")], ...MIDDLEWARE.map((f) => [f, read(f)] as [string, string | null])];
  for (const [name, text] of sources) if (name && text && /X-Frame-Options|Content-Security-Policy|frame-ancestors/i.test(text)) headerFiles.push(name);
  if (headerFiles.length) {
    found.push(`framing headers (X-Frame-Options or Content-Security-Policy) in ${headerFiles.join(", ")}`);
    fixes.push(
      configured
        ? "With the plugin, `inspa` opens the app directly and these can keep the canvas blank: start it with `inspa --proxy`, which relaxes them for the canvas only."
        : "The proxy relaxes these for the canvas only, so nothing to do unless you pass --keep-headers or --no-proxy.",
    );
  }
  if (config) {
    const base = project.framework === "next" ? /\b(basePath|assetPrefix)\s*:\s*["'`]([^"'`]+)["'`]/.exec(config) : /\bbase\s*:\s*["'`]([^"'`]*)["'`]/.exec(config);
    const path = base ? (base.length === 3 ? base[2] : base[1]) : null;
    const key = base ? (base.length === 3 ? base[1] : "base") : null;
    if (path && path !== "/" && path !== "./" && !/^https?:/.test(path)) {
      found.push(`\`${key}: "${path}"\` in ${configName}, so the app is not at the root of its dev server`);
      fixes.push(`If the canvas shows a 404, start with \`inspa --url http://localhost:${project.port ?? 3000}${path.startsWith("/") ? path : `/${path}`}\`.`);
    } else if (project.framework === "next" && /\b(basePath|assetPrefix)\s*:/.test(config)) {
      found.push(`a computed basePath or assetPrefix in ${configName}`);
      fixes.push(`If the canvas shows a 404, pass the app's full address with --url.`);
    }
  }
  const script = project.devScript?.command ?? "";
  const serverFile = SERVER_FILES.find((f) => read(f) !== null);
  if (CUSTOM_SERVER.test(script) || (serverFile && project.devScript && !/\b(vite|next|react-router|remix|react-scripts|webpack)\b/.test(script))) {
    found.push(`a custom server (\`${script || serverFile}\`)`);
    fixes.push(`If \`inspa\` can't tell when it is ready, ${PASS_URL_HINT}.`);
  }
  if (!found.length) return ok("framing", "Framing: nothing in the config that commonly blocks the canvas (framing headers, a base path, a custom server).");
  const warning = found.length > 1 || !(headerFiles.length && !configured);
  const message = `Framing: ${found.join("; ")}.`;
  if (!warning) return ok("framing", `${message} ${fixes[0]}`);
  return warn("framing", message, fixes.join(" "));
}

// --- git --------------------------------------------------------------------------------------------

/** The host of a git remote URL, never its user, password or token. */
export function remoteHost(url: string): string {
  const scp = /^[^@/]+@([^:/]+):/.exec(url);
  if (scp) return scp[1]!;
  try {
    return new URL(url).hostname || "a local folder";
  } catch {
    return "a local folder";
  }
}

async function checkGitRepo(dir: string, deps: ProjectDoctorDeps): Promise<DoctorLine> {
  const late = () => warn("git", `git did not answer in ${deps.commandSeconds} s, so doctor could not check the repository.`, "Run `git status` in this folder to see what it waits for.");
  const pre = await deps.gitPreflight(dir);
  // Every git call is read only: `--no-optional-locks` (./doctor-exec.ts), so `git status` does not refresh .git/index.
  const [top, status, remotesV] = pre.ok
    ? await Promise.all([
        deps.run("git", ["rev-parse", "--show-toplevel"], dir),
        deps.run("git", ["status", "--porcelain"], dir),
        deps.run("git", ["remote", "-v"], dir),
      ])
    : [null, null, null];
  if ([top, status, remotesV].includes(TIMED_OUT) || deps.timedOut().some((c) => c === "git" || c === "xcode-select")) return late();
  if (!pre.ok && pre.problem) {
    const link = pre.problem.action.kind === "link" ? ` ${pre.problem.action.url}` : "";
    return problem("git", `git: ${pre.problem.title}`, `${pre.problem.message}${link}`);
  }
  const repo = checkGit(dir, coreDeps(deps.fs, deps.env, { "git rev-parse --show-toplevel": top }));
  if (!repo.ok) return { ...repo, id: "git" } as DoctorLine;
  const root = repo.message.replace(/^git repository at /, "");
  const changes = status && status.code === 0 ? status.stdout.split("\n").filter((l) => l.trim()).length : null;
  const state = changes === null ? "" : changes === 0 ? ", no uncommitted changes" : `, ${changes} uncommitted change${changes === 1 ? "" : "s"}`;
  // `origin\thttps://host/x.git (push)`: the first remote, origin first.
  const remotes = (remotesV?.code === 0 ? remotesV.stdout : "").split("\n").map((l) => l.trim().split(/\s+/)).filter((p) => p.length >= 2) as [string, string][];
  const chosen = remotes.find(([name]) => name === "origin") ?? remotes[0];
  if (!chosen) {
    return warn("git", `git: repository at ${root}${state}; no remote, so hand-off can make the branch but not push it.`, "Add one: `git remote add origin <url>` (create the repository on GitHub first).");
  }
  const message = `git: repository at ${root}${state}; hand-off pushes to ${chosen[0]} (${remoteHost(chosen[1])}).`;
  if (pre.identity.state === "missing") {
    return warn(
      "git",
      `${message} git has no name and email for this project, so a variant or hand-off can't be committed.`,
      'Run `git config --global user.name "Your Name"` and `git config --global user.email you@example.com` (leave out --global for this project only).',
    );
  }
  return ok("git", message);
}

// --- old name ---------------------------------------------------------------------------------------

function checkOldName(dir: string, deps: ProjectDoctorDeps): DoctorLine {
  const found = safe(() => deps.legacy(dir), []);
  if (!found.length) return ok("old-name", "Nothing left over from before the product was renamed Inspa.");
  return warn(
    "old-name",
    `Set up before the rename to Inspa: ${found.map((f) => `${f.file} (${f.found})`).join("; ")}.`,
    found.map((f) => `${f.file}: ${f.fix}.`).join(" "),
  );
}

// --- all of them ------------------------------------------------------------------------------------

/** Folders a command's path is shown in full from: the system's and the usual package managers' own. */
const TOOL_DIRS = ["/bin", "/sbin", "/usr/bin", "/usr/sbin", "/usr/local/bin", "/opt/homebrew/bin", "/opt/local/bin"];

/**
 * Everything doctor prints goes through this (#1444): the value of every secret-named variable, in the
 * environment or the project's `.env` files, is masked wherever it appears, a path included (see
 * ./diagnose/redact.ts, which also masks known key shapes). A variable that names a program
 * (`INSPA_CURSOR_BIN`, `INSPA_GIT`, any `*_BIN`) is shown by its file name only, unless it is in the project
 * or a system tool folder: its folder may itself be something to keep private.
 */
export function doctorRedactor(dir: string, fs: WorkspaceFs, env: Record<string, string | undefined>): (text: string) => string {
  const redact = createRedactor({ files: { readFile: (rel) => safe(() => fs.readFile(join(dir, rel)), null) }, env });
  const bins = Object.entries(env)
    .filter(([name, value]) => (/_BIN$/.test(name) || name === "INSPA_GIT") && value && /[\\/]/.test(value))
    .map(([, value]) => value!.trim())
    .filter((value) => !(value.startsWith(`${dir}/`) || TOOL_DIRS.some((d) => value === `${d}/${basename(value)}`)))
    .sort((a, b) => b.length - a.length);
  return (text) => {
    let out = text;
    for (const bin of bins) if (out.includes(bin)) out = out.split(bin).join(basename(bin));
    return redact(out);
  };
}

/** The project checks for `cwd` (and `--app`), in display order. Never throws. */
export async function runProjectChecks(cwd: string, deps: ProjectDoctorDeps, options: { app?: string } = {}): Promise<ProjectChecks> {
  const lines: DoctorLine[] = [];
  const mono = checkMonorepo(cwd, options.app, deps);
  if (mono.line) lines.push(mono.line);
  let summary: ProjectSummary | null = null;
  // git runs while the files are read and the port is asked: everything outside shares one deadline.
  const gitLine = checkGitRepo(mono.dir ?? cwd, deps);
  if (mono.dir) {
    const dir = mono.dir;
    const project = detectProject(dir, deps.fs);
    const react = installedVersion(deps.fs, dir, "react") ?? (project.reactMajor !== null ? String(project.reactMajor) : null);
    const pm = checkPackageManager(dir, deps);
    lines.push(pm.line);
    const installed = checkDependencies(dir, pm.pm, deps);
    if (installed) lines.push(installed);
    lines.push(checkFramework(project, react));
    const source = checkSource(project, react, pm.pm, deps);
    lines.push(source.line);
    lines.push(checkInspaPackages(dir, pm.root, pm.pm, source.imported, deps));
    const command = devCommandLine(project, mono.app);
    if (project.framework !== "unknown" || command) {
      lines.push(checkDevScript(project, command));
      const port = await checkDevPort(project, command, deps);
      if (port) lines.push(port);
    }
    const framing = checkFraming(project, source.configured, deps);
    if (framing) lines.push(framing);
    summary = {
      dir,
      framework: project.framework,
      variant: supportVariant(project),
      react,
      packageManager: pm.pm,
      devCommand: command,
      port: project.port,
      support: project.framework === "unknown" ? null : { plugin: source.plugin, zeroConfig: source.zeroConfig, fixture: source.fixture },
    };
  }
  const dir = mono.dir ?? cwd;
  lines.push(await gitLine);
  lines.push(checkOldName(dir, deps));

  // A dev script or a config can hold a secret (`API_KEY=... vite`): nothing is printed without redaction.
  const redact = doctorRedactor(dir, deps.fs, deps.env);
  const clean = (s: string | undefined) => (s === undefined ? undefined : redact(s));
  return {
    lines: lines.map((l) => ({ ...l, message: redact(l.message), ...(l.fix ? { fix: clean(l.fix) } : {}) })),
    project: summary && { ...summary, devCommand: summary.devCommand && redact(summary.devCommand) },
  };
}
