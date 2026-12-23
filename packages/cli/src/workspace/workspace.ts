/**
 * Workspaces (#1439): which repo is this folder part of, and which React apps in it can be started?
 *
 * Two pure functions over an injected `WorkspaceFs` (`nodeWorkspaceFs` in ./node-fs.ts is the real one).
 * Nothing is spawned, nothing is imported from the project, and neither function throws: a file that is
 * missing, unreadable or malformed counts as "not there".
 *
 * `findWorkspace(dir, fs)` walks up from `dir` (the root itself, a package, or any folder inside one) to
 * the nearest folder that carries a workspace marker, and stops at the repo top (`.git`) or the disk root:
 * - "workspaces": the `workspaces` field of package.json (npm, yarn, bun), as an array or `{ packages }`;
 * - "pnpm-workspace.yaml" (its `packages:` list; when the file exists it replaces the package.json field,
 *   as pnpm does; without a list it means every folder with a package.json);
 * - "turbo.json" / "turbo.jsonc" (Turborepo; a package-level one with `extends` is not a root). Turborepo
 *   adds no packages of its own, it runs the package manager's workspaces;
 * - "nx.json" (Nx). Every folder with a `project.json` under the root is a package too.
 * The result (`Workspace`):
 * - `root`, `markers` (the ones above that were found, in that order), `tools` (`turbo`, `nx`).
 * - With no marker, a repo that is no app itself but has apps in its folders (`frontend/`, `apps/web`) is a workspace of those.
 * - `single`: true when none of this was found. Then `root` is the nearest folder with a package.json (or
 *   `dir` when there is none) and `packages` holds just that folder: a single-app repo.
 * - `patterns`: the workspace globs as written. `*` and `?` match inside one folder name, `**` any depth,
 *   `{a,b}` alternatives, `!pattern` removes matches. node_modules and dot-folders never match a wildcard.
 * - `packages`: `{ name, dir, path, source }`, sorted by `path` (posix, relative to the root; the root is
 *   "."). A glob match is a package when it has a package.json; the root is one when it has a
 *   package.json or project.json. `name` is the package.json name, then the project.json name, then the
 *   folder name.
 * - `current`: the `path` of the innermost package that contains `dir` (so "." at the root, "apps/web"
 *   from apps/web or apps/web/src), or null when `dir` is in no package.
 * - `packageManager`: as `detectProject` reports it for the root.
 *
 * `listApps(workspace, fs)` returns the packages that are runnable React apps (`WorkspaceApp`), in
 * `packages` order. A package is one when it depends on React and has a way to start its dev server:
 * - React: `react` in its own package.json (any dependency field). In an Nx repo a project without
 *   dependencies of its own uses the root package.json (the "integrated" layout).
 * - dev, first match: (1) the dev script `detectProject` picks from package.json ("script");
 *   (2) in an Nx repo, a `dev` or `serve` target in project.json ("nx-target"); (3) in an Nx repo, the
 *   target a plugin in nx.json infers from the framework's config file, e.g. `@nx/vite/plugin` and a
 *   vite.config ("nx-inferred"; a Vite config in library mode gets none).
 *   An Nx target only counts when the framework is known, from `detectProject` or from the target's
 *   executor (`@nx/vite:dev-server`, `@nx/next:server`, ...): `serve` on a Node API is not an app.
 * - Libraries (no dev script or target) are left out. So is the root of a workspace unless it has a known
 *   framework (`"dev": "turbo dev"` at the root is not an app). A single-app repo returns its one app,
 *   or nothing when that folder is not a runnable React app.
 * Each app has `name`, `dir`, `path`, `framework`, `dev` (`source`, `name`, and `command`: the script
 * body, the target's command or executor, or the plugin), `devCommand` + `devCwd` (the line that starts
 * it and the folder to run it in: `pnpm run dev` in the app, `npx --no-install nx run shop:serve` at the root),
 * `current` (it is `workspace.current`) and `project` (the full `detectProject` result: port, config).
 */
import { basename, dirname, join, relative, sep } from "node:path";
import { detectProject, type DetectFs, type DetectedProject, type PackageManager, type ProjectFramework } from "../detect/project.js";

/** The file reads the workspace functions need: `DetectFs` plus a folder listing. Any of them may throw. */
export interface WorkspaceFs extends DetectFs {
  /** Names of the folders directly inside `path`; empty when it is not a folder or cannot be read. */
  listDirs(path: string): string[];
}

export type WorkspaceMarker = "workspaces" | "pnpm-workspace.yaml" | "turbo.json" | "nx.json";

export interface WorkspacePackage {
  name: string;
  /** Absolute path. */
  dir: string;
  /** Relative to the workspace root, with `/`; "." for the root. */
  path: string;
  /** What made it a package: the root itself, a workspace glob, or an Nx project.json. */
  source: "root" | "pattern" | "project.json";
}

export interface Workspace {
  /** The folder that was asked about. */
  dir: string;
  root: string;
  /** True when no workspace marker was found: a single-app repo. */
  single: boolean;
  markers: WorkspaceMarker[];
  tools: { turbo: boolean; nx: boolean };
  packageManager: PackageManager;
  patterns: string[];
  packages: WorkspacePackage[];
  /** `path` of the innermost package that contains `dir`, or null. */
  current: string | null;
}

export interface WorkspaceApp {
  name: string;
  dir: string;
  path: string;
  framework: ProjectFramework;
  dev: {
    source: "script" | "nx-target" | "nx-inferred";
    /** The script or target name. */
    name: string;
    /** The script body, the target's command or executor, or the inferring plugin. */
    command: string;
  };
  /** The command line that starts the dev server, run in `devCwd`. */
  devCommand: string;
  devCwd: string;
  /** True when the folder the workspace was looked up from is this app (or inside it). */
  current: boolean;
  project: DetectedProject;
}

/** Folders a wildcard never matches. */
const NEVER = new Set(["node_modules"]);
/** Folders the search for Nx project.json files does not enter (build output, caches). */
const NX_SKIP = new Set(["node_modules", "dist", "build", "out", "coverage", "tmp"]);
/** Limits that keep a walk over a huge or cyclic tree bounded. */
const MAX_DEPTH = 8;
const MAX_FOLDERS = 5000;
const MAX_UP = 64;

const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
/** Target names tried for an Nx project's dev server, in order. */
export const NX_DEV_TARGETS = ["dev", "serve"] as const;

type Json = Record<string, unknown>;
type Family = Exclude<ProjectFramework, "unknown">;

/** Nx executors that start a dev server, and the framework each means. */
const NX_DEV_EXECUTORS: ReadonlyArray<readonly [RegExp, Family]> = [
  [/^@(?:nx|nrwl)\/vite:dev-server$/, "vite"],
  [/^@(?:nx|nrwl)\/next:server$/, "next"],
  [/^@(?:nx|nrwl)\/remix:serve$/, "remix"],
  [/^@(?:nx|nrwl)\/(?:webpack|web|react):dev-server$/, "webpack"],
];

/** Nx plugins that infer a dev-server target from a config file: frameworks, option name, default target. */
const NX_PLUGINS: Readonly<Record<string, { families: Family[]; option: string; target: string }>> = {
  "@nx/vite/plugin": { families: ["vite", "react-router", "remix"], option: "serveTargetName", target: "serve" },
  "@nx/next/plugin": { families: ["next"], option: "devTargetName", target: "dev" },
  "@nx/remix/plugin": { families: ["remix"], option: "devTargetName", target: "dev" },
  "@nx/react-router/plugin": { families: ["react-router"], option: "devTargetName", target: "dev" },
  "@nx/webpack/plugin": { families: ["webpack"], option: "serveTargetName", target: "serve" },
};

/** How each package manager runs a script, and a local binary, in the form that never downloads a package that is not installed. */
const RUN: Readonly<Record<PackageManager, { script: string; exec: string }>> = {
  npm: { script: "npm run", exec: "npx --no-install" },
  pnpm: { script: "pnpm run", exec: "pnpm exec" },
  yarn: { script: "yarn run", exec: "yarn" },
  bun: { script: "bun run", exec: "bunx --no-install" },
};

function isObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()) : [];
}

/** JSON, or JSON with comments and trailing commas (turbo.json, project.json are often written that way). */
export function parseJsonc(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Drop comments outside strings, then trailing commas.
    const bare = text.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str: string | undefined) => str ?? "");
    try {
      return JSON.parse(bare.replace(/("(?:[^"\\]|\\.)*")|,(\s*[}\]])/g, (_m, str: string | undefined, close: string | undefined) => str ?? close ?? ""));
    } catch {
      return null;
    }
  }
}

/** The `packages:` list of a pnpm-workspace.yaml (block or inline form), or null when it has none. */
export function pnpmWorkspacePatterns(yaml: string): string[] | null {
  const lines = yaml.split(/\r?\n/);
  const unquote = (s: string) => {
    const t = s.trim();
    const q = t.match(/^(["'])(.*)\1/);
    return (q ? (q[2] ?? "") : t.replace(/\s+#.*$/, "")).trim();
  };
  for (let i = 0; i < lines.length; i++) {
    const head = (lines[i] ?? "").match(/^packages\s*:\s*(.*)$/);
    if (!head) continue;
    const rest = (head[1] ?? "").replace(/^#.*$/, "").trim();
    if (rest.startsWith("[")) {
      return rest
        .replace(/^\[|\].*$/g, "")
        .split(",")
        .map(unquote)
        .filter(Boolean);
    }
    const out: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j] ?? "";
      if (/^\s*(#.*)?$/.test(line)) continue;
      const item = line.match(/^\s*-\s+(.*)$/);
      if (!item) break;
      const value = unquote(item[1] ?? "");
      if (value) out.push(value);
    }
    return out;
  }
  return null;
}

/** `{a,b}` alternatives of a glob, expanded (nested braces too). */
function expandBraces(pattern: string): string[] {
  const m = pattern.match(/\{([^{}]*)\}/);
  if (!m || m.index === undefined) return [pattern];
  const before = pattern.slice(0, m.index);
  const after = pattern.slice(m.index + m[0].length);
  return (m[1] ?? "").split(",").flatMap((alt) => expandBraces(before + alt + after));
}

/** Segments of a glob: no `./`, no empty parts, no trailing slash. */
function segmentsOf(pattern: string): string[] {
  return pattern.split(/[\\/]+/).filter((s) => s !== "" && s !== ".");
}

function segmentRegExp(segment: string): RegExp {
  const source = segment
    .replace(/[.+^$()|[\]\\{}]/g, "\\$&")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`^${source}$`);
}

/** True when the posix path `path` (relative to the root) matches the glob. */
export function matchesGlob(pattern: string, path: string): boolean {
  const parts = path === "." ? [] : path.split("/");
  return expandBraces(pattern).some((alt) => {
    const segs = segmentsOf(alt);
    const match = (si: number, pi: number): boolean => {
      if (si === segs.length) return pi === parts.length;
      const seg = segs[si] ?? "";
      if (seg === "**") {
        for (let k = pi; k <= parts.length; k++) if (match(si + 1, k)) return true;
        return false;
      }
      return pi < parts.length && segmentRegExp(seg).test(parts[pi] ?? "") && match(si + 1, pi + 1);
    };
    return match(0, 0);
  });
}

interface Io {
  read(path: string): string | null;
  exists(path: string): boolean;
  dirs(path: string): string[];
  json(path: string): Json | null;
}

/** `fs` with every call guarded: a throw is "not there". */
function guarded(fs: WorkspaceFs): Io {
  const read = (path: string): string | null => {
    try {
      const text = fs.readFile(path);
      return typeof text === "string" ? text : null;
    } catch {
      return null;
    }
  };
  return {
    read,
    exists(path) {
      try {
        return fs.exists(path) === true;
      } catch {
        return false;
      }
    },
    dirs(path) {
      try {
        return strings(fs.listDirs(path)).sort();
      } catch {
        return [];
      }
    },
    json(path) {
      const text = read(path);
      if (text === null) return null;
      const v = parseJsonc(text);
      return isObject(v) ? v : null;
    },
  };
}

function workspacesField(manifest: Json | null): string[] | null {
  const field = manifest?.workspaces;
  if (Array.isArray(field)) return strings(field);
  if (isObject(field) && Array.isArray(field.packages)) return strings(field.packages);
  return null;
}

function turboRootAt(dir: string, io: Io): boolean {
  for (const name of ["turbo.json", "turbo.jsonc"]) {
    const path = join(dir, name);
    if (!io.exists(path)) continue;
    // A package's own turbo.json extends the root one (`"extends": ["//"]`).
    return io.json(path)?.extends === undefined;
  }
  return false;
}

function markersAt(dir: string, io: Io): WorkspaceMarker[] {
  const out: WorkspaceMarker[] = [];
  if (workspacesField(io.json(join(dir, "package.json"))) !== null) out.push("workspaces");
  if (io.exists(join(dir, "pnpm-workspace.yaml"))) out.push("pnpm-workspace.yaml");
  if (turboRootAt(dir, io)) out.push("turbo.json");
  if (io.exists(join(dir, "nx.json"))) out.push("nx.json");
  return out;
}

/** Folders under `root` that match one glob. Literal segments are looked up, wildcards list the folder. */
function expandPattern(root: string, pattern: string, io: Io, budget: { left: number }): string[] {
  const out: string[] = [];
  const walk = (dir: string, segs: string[], depth: number) => {
    if (segs.length === 0) {
      out.push(dir);
      return;
    }
    if (depth > MAX_DEPTH || budget.left <= 0) return;
    const [seg = "", ...rest] = segs;
    if (seg === "..") return;
    if (seg === "**") {
      walk(dir, rest, depth);
      for (const name of io.dirs(dir)) {
        if (NEVER.has(name) || name.startsWith(".")) continue;
        budget.left--;
        walk(join(dir, name), segs, depth + 1);
      }
    } else if (/[*?]/.test(seg)) {
      const re = segmentRegExp(seg);
      for (const name of io.dirs(dir)) {
        if (NEVER.has(name) || name.startsWith(".") || !re.test(name)) continue;
        budget.left--;
        walk(join(dir, name), rest, depth + 1);
      }
    } else {
      walk(join(dir, seg), rest, depth + 1);
    }
  };
  for (const alt of expandBraces(pattern)) walk(root, segmentsOf(alt), 0);
  return out;
}

/** Folders under `root` that hold an Nx project.json. A project's own subfolders are not searched. */
function nxProjectDirs(root: string, io: Io, budget: { left: number }): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > MAX_DEPTH) return;
    for (const name of io.dirs(dir)) {
      if (NX_SKIP.has(name) || name.startsWith(".") || budget.left <= 0) continue;
      budget.left--;
      const sub = join(dir, name);
      if (io.exists(join(sub, "project.json"))) out.push(sub);
      else if (!io.exists(join(sub, "package.json"))) walk(sub, depth + 1);
    }
  };
  walk(root, 1);
  return out;
}

function posixPath(root: string, dir: string): string {
  return relative(root, dir).split(sep).join("/") || ".";
}

/** In an Nx repo the project.json name is the project's name (what `nx run` takes); else package.json's. */
function nameOf(dir: string, io: Io, nx: boolean): string {
  for (const file of nx ? ["project.json", "package.json"] : ["package.json"]) {
    const name = io.json(join(dir, file))?.name;
    if (typeof name === "string" && name.trim()) return name.trim();
  }
  return basename(dir);
}

/** The folders of a repo that is no app itself where its apps usually are: directly inside it, or in `apps/` or `packages/`. */
function appFolders(dir: string, fs: WorkspaceFs, io: Io): string[] {
  if (io.exists(join(dir, "index.html")) || detectProject(dir, fs).framework !== "unknown") return [];
  const budget = { left: MAX_FOLDERS };
  return ["*", "apps/*", "packages/*"]
    .flatMap((pattern) => expandPattern(dir, pattern, io, budget))
    .filter((d) => io.exists(join(d, "package.json")) && detectProject(d, fs).framework !== "unknown")
    .map((d) => posixPath(dir, d));
}

/** Find the workspace `dir` belongs to. Pure over `fs`; never throws. See the file header. */
export function findWorkspace(dir: string, fs: WorkspaceFs): Workspace {
  const io = guarded(fs);

  let root: string | null = null;
  let markers: WorkspaceMarker[] = [];
  let nearestManifest: string | null = null;
  for (let d = dir, i = 0; i < MAX_UP; d = dirname(d), i++) {
    markers = markersAt(d, io);
    if (markers.length > 0) {
      root = d;
      break;
    }
    if (nearestManifest === null && io.exists(join(d, "package.json"))) nearestManifest = d;
    if (io.exists(join(d, ".git")) || dirname(d) === d) break;
  }
  // Apps side by side in folders nothing declares: `frontend/` beside a Python server, `apps/web` with its own lockfile.
  const undeclared = root === null && (nearestManifest ?? dir) === dir ? appFolders(dir, fs, io) : [];
  if (undeclared.length) root = dir;
  const single = root === null;
  const top = root ?? nearestManifest ?? dir;
  const tools = { turbo: markers.includes("turbo.json"), nx: markers.includes("nx.json") };

  let patterns = undeclared;
  if (markers.includes("pnpm-workspace.yaml")) {
    patterns = pnpmWorkspacePatterns(io.read(join(top, "pnpm-workspace.yaml")) ?? "") ?? ["**"];
  } else if (markers.includes("workspaces")) {
    patterns = workspacesField(io.json(join(top, "package.json"))) ?? [];
  }

  const found = new Map<string, WorkspacePackage["source"]>();
  if (io.exists(join(top, "package.json")) || (tools.nx && io.exists(join(top, "project.json")))) found.set(top, "root");
  const budget = { left: MAX_FOLDERS };
  const negative = patterns.filter((p) => p.startsWith("!")).map((p) => p.slice(1));
  for (const pattern of patterns) {
    if (pattern.startsWith("!")) continue;
    for (const match of expandPattern(top, pattern, io, budget)) {
      if (found.has(match) || !io.exists(join(match, "package.json"))) continue;
      const path = posixPath(top, match);
      if (!negative.some((n) => matchesGlob(n, path))) found.set(match, "pattern");
    }
  }
  if (tools.nx) {
    for (const match of nxProjectDirs(top, io, budget)) if (!found.has(match)) found.set(match, "project.json");
  }

  const packages = [...found]
    .map(([pkgDir, source]): WorkspacePackage => ({ name: nameOf(pkgDir, io, tools.nx), dir: pkgDir, path: posixPath(top, pkgDir), source }))
    .sort((a, b) => (a.path === "." ? -1 : b.path === "." ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  let current: WorkspacePackage | null = null;
  for (const pkg of packages) {
    const inside = dir === pkg.dir || dir.startsWith(pkg.dir.endsWith(sep) ? pkg.dir : pkg.dir + sep);
    if (inside && (current === null || pkg.dir.length > current.dir.length)) current = pkg;
  }

  return {
    dir,
    root: top,
    single,
    markers,
    tools,
    packageManager: detectProject(top, fs).packageManager,
    patterns,
    packages,
    current: current?.path ?? null,
  };
}

function depsOf(manifest: Json | null): Record<string, unknown> {
  const deps: Record<string, unknown> = {};
  for (const field of DEP_FIELDS) {
    const value = manifest?.[field];
    if (isObject(value)) Object.assign(deps, value);
  }
  return deps;
}

interface NxDev {
  source: "nx-target" | "nx-inferred";
  name: string;
  command: string;
  framework: Family | null;
}

/** A `dev` or `serve` target written in project.json. */
function nxExplicitTarget(projectJson: Json | null): NxDev | null {
  const targets = isObject(projectJson?.targets) ? projectJson.targets : {};
  for (const name of NX_DEV_TARGETS) {
    const target = targets[name];
    if (!isObject(target)) continue;
    const executor = typeof target.executor === "string" ? target.executor : null;
    const options = isObject(target.options) ? target.options : {};
    const first: unknown = Array.isArray(options.commands) ? options.commands[0] : undefined;
    const command = [target.command, options.command, isObject(first) ? first.command : first].find(
      (c): c is string => typeof c === "string" && c.trim() !== "",
    );
    const framework = NX_DEV_EXECUTORS.find(([re]) => executor !== null && re.test(executor))?.[1] ?? null;
    return { source: "nx-target", name, command: command ?? executor ?? name, framework };
  }
  return null;
}

/** The dev-server target a plugin listed in nx.json infers for this project, from its config file. */
function nxInferredTarget(nxJson: Json | null, project: DetectedProject, io: Io): NxDev | null {
  if (project.framework === "unknown" || project.configFile === null) return null;
  for (const entry of Array.isArray(nxJson?.plugins) ? (nxJson.plugins as unknown[]) : []) {
    const plugin = typeof entry === "string" ? entry : isObject(entry) && typeof entry.plugin === "string" ? entry.plugin : null;
    const known = plugin === null ? undefined : NX_PLUGINS[plugin];
    if (plugin === null || !known || !known.families.includes(project.framework)) continue;
    // A Vite config in library mode builds a package; Nx infers no dev server for it.
    if (plugin === "@nx/vite/plugin" && /\blib\s*:\s*\{/.test(io.read(project.configFile) ?? "")) continue;
    const options = isObject(entry) && isObject(entry.options) ? entry.options : {};
    const custom = options[known.option];
    const name = typeof custom === "string" && custom.trim() ? custom.trim() : known.target;
    return { source: "nx-inferred", name, command: plugin, framework: project.framework };
  }
  return null;
}

/** The runnable React apps of a workspace. Pure over `fs`; never throws. See the file header. */
export function listApps(workspace: Workspace, fs: WorkspaceFs): WorkspaceApp[] {
  const io = guarded(fs);
  const nx = workspace.tools.nx;
  const nxJson = nx ? io.json(join(workspace.root, "nx.json")) : null;
  const rootHasReact = "react" in depsOf(io.json(join(workspace.root, "package.json")));
  const apps: WorkspaceApp[] = [];

  for (const pkg of workspace.packages) {
    const project = detectProject(pkg.dir, fs);
    const deps = depsOf(io.json(join(pkg.dir, "package.json")));
    let framework = project.framework;
    let dev: WorkspaceApp["dev"] | null = null;
    let devCommand = "";
    let devCwd = pkg.dir;

    if (project.devScript) {
      dev = { source: "script", ...project.devScript };
      devCommand = `${RUN[project.packageManager].script} ${project.devScript.name}`;
    } else if (nx) {
      const target = nxExplicitTarget(io.json(join(pkg.dir, "project.json"))) ?? nxInferredTarget(nxJson, project, io);
      if (target && framework === "unknown" && target.framework) framework = target.framework;
      if (target && framework !== "unknown") {
        dev = { source: target.source, name: target.name, command: target.command };
        devCommand = `${RUN[workspace.packageManager].exec} nx run ${pkg.name}:${target.name}`;
        devCwd = workspace.root;
      }
    }
    if (!dev) continue;

    const react = "react" in deps || (nx && rootHasReact && Object.keys(deps).length === 0 && framework !== "unknown");
    if (!react) continue;
    // The root of a monorepo is an app only when it is one itself, not when it merely starts the others.
    if (!workspace.single && pkg.path === "." && framework === "unknown") continue;

    apps.push({ name: pkg.name, dir: pkg.dir, path: pkg.path, framework, dev, devCommand, devCwd, current: workspace.current === pkg.path, project });
  }
  return apps;
}
