/**
 * Monorepos: which app does `inspa` open? (#1440)
 *
 * `resolveApp({ cwd, app? })` decides without asking anyone. In order:
 * 1. `--app <name|path>` names one of the workspace's runnable apps (`listApps`): by package name (the
 *    part after an npm scope is enough when only one app has it), or by its folder, written from `cwd`,
 *    from the workspace root, or as a full path. No match, or more than one: `PickError` with the list.
 * 2. `cwd` is an app itself (one of the workspace's apps, or a folder with a known framework that is not
 *    the root of a workspace with apps): that folder, as before this ticket.
 * 3. `cwd` is inside one app (`apps/web/src`): that app's folder.
 * 4. The workspace has no runnable app: `cwd` (the caller's "can't tell what kind of app" message says why).
 * 5. It has exactly one: that one.
 * 6. It has several: `{ kind: "choose", apps, remembered }`. Nothing is guessed.
 *
 * A workspace root is a workspace first. A framework in its package.json (dev dependencies hoisted to the
 * root, an Nx integrated repo) does not make it an app, and neither does a dev script that starts the
 * others (`turbo dev`, `nx run-many`, `pnpm -r dev`, `concurrently`, ...). It is an app too only when
 * `rootIsApp`: it has an entry of its own (index.html, or an `app` / `pages` / `src/routes` folder) and a
 * dev script that runs a dev server directly. Such a root is listed alongside the other apps: from the
 * root (or a folder of it that is in no other package) with other apps around, steps 2 and 3 do not
 * choose it silently, step 6 asks.
 *
 * `pickApp(opts)` is `resolveApp` plus the question. With `ask` (a terminal) it prints a numbered list and
 * asks; the answer is a number, a name or a path, and Enter takes the remembered app when there is one.
 * Without `ask` it throws a `PickError` that lists the apps and the `--app` to pass. It never guesses.
 *
 * The last choice (asked, or given with `--app`) is remembered per workspace root in the per-user config
 * folder (`<configDir>/workspace-apps.json`, see cloud-auth.ts `configDir`), never in the repo. It is only
 * the default of the question: a remembered app that is gone is ignored. A store that cannot be read or
 * written is ignored too.
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PASS_URL_HINT, type ConnectDeps } from "../attach/connect.js";
import { configDir, type Env } from "../config-dir.js";
import { detectProject, type ProjectFramework } from "../detect/index.js";
import { nodeWorkspaceFs } from "./node-fs.js";
import { findWorkspace, listApps, NX_DEV_TARGETS, parseJsonc, type Workspace, type WorkspaceApp, type WorkspaceFs } from "./workspace.js";

/** A failed pick, with a message that is ready to show. */
export class PickError extends Error {}

export interface ResolveOptions {
  /** The folder `inspa` was run in. */
  cwd: string;
  /** `--app`: a package name or a folder. */
  app?: string | undefined;
  fs?: WorkspaceFs;
  /** The remembered-choices file. Default: `rememberedAppsPath()`. */
  file?: string;
}

export type ResolvedApp =
  | {
      kind: "dir";
      /** The project root to use. */
      dir: string;
      /** The workspace app it is, when it is one. */
      app: WorkspaceApp | null;
      workspace: Workspace;
      /** "cwd": the folder itself; "flag": `--app`; "inside": cwd is inside it; "only": the workspace's one app. */
      how: "cwd" | "flag" | "inside" | "only";
    }
  | { kind: "choose"; workspace: Workspace; apps: WorkspaceApp[] /** The app chosen last time, when it is still there. */; remembered: WorkspaceApp | null };

export interface PickOptions extends ResolveOptions {
  /** Asks one question and resolves with the typed line. Undefined when there is no terminal. */
  ask?: ((question: string) => Promise<string>) | undefined;
  out: (text: string) => void;
}

export interface PickedApp {
  dir: string;
  app: WorkspaceApp | null;
  workspace: Workspace;
  how: "cwd" | "flag" | "inside" | "only" | "asked";
}

const FRAMEWORK_NAMES: Record<ProjectFramework, string> = {
  vite: "Vite",
  next: "Next.js",
  "react-router": "React Router",
  remix: "Remix",
  astro: "Astro",
  cra: "Create React App",
  webpack: "webpack",
  unknown: "",
};

export const rememberedAppsPath = (env: Env = process.env) => path.join(configDir(env), "workspace-apps.json");

interface Store {
  version: 1;
  /** Workspace root -> the `path` of the app chosen last. */
  workspaces: Record<string, string>;
}

function readStore(file: string): Store {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<Store> | null;
    const workspaces: Record<string, string> = {};
    for (const [root, app] of Object.entries(raw?.workspaces ?? {})) if (typeof app === "string" && app) workspaces[root] = app;
    return { version: 1, workspaces };
  } catch {
    return { version: 1, workspaces: {} };
  }
}

/** Every remembered choice: workspace root -> the `path` of the app chosen last. Empty when the store cannot be read. */
export function rememberedApps(file: string): Record<string, string> {
  return readStore(file).workspaces;
}

/** The `path` of the app chosen last in this workspace, or null. */
export function readRememberedApp(file: string, workspaceRoot: string): string | null {
  const store = readStore(file);
  return Object.hasOwn(store.workspaces, workspaceRoot) ? store.workspaces[workspaceRoot]! : null;
}

/** Remember the choice for this workspace. A store that cannot be written is not an error. */
export function rememberApp(file: string, workspaceRoot: string, appPath: string): void {
  try {
    const store = readStore(file);
    if (store.workspaces[workspaceRoot] === appPath) return;
    store.workspaces[workspaceRoot] = appPath;
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, file);
    chmodSync(file, 0o600);
  } catch {
    /* remembering is a convenience */
  }
}

/** The apps, one per line: `  1. web    apps/web    Vite`. `numbered` adds the numbers the question takes. */
export function formatApps(apps: readonly WorkspaceApp[], opts: { numbered?: boolean; remembered?: WorkspaceApp | null } = {}): string {
  const nameWidth = Math.max(...apps.map((a) => a.name.length));
  const pathWidth = Math.max(...apps.map((a) => a.path.length));
  return apps
    .map((a, i) => {
      const cells = [a.name.padEnd(nameWidth), a.path.padEnd(pathWidth), FRAMEWORK_NAMES[a.framework]];
      const line = `  ${opts.numbered ? `${String(i + 1).padStart(String(apps.length).length)}. ` : ""}${cells.join("  ")}`.trimEnd();
      return opts.remembered === a ? `${line}  (last used)` : line;
    })
    .join("\n");
}

/** A dev script that starts other packages' scripts instead of a dev server of its own. */
const ORCHESTRATOR =
  /(^|[\s;&|"'/])(turbo|nx|lerna|npm-run-all2?|run-p|run-s|concurrently|wireit|ultra|wsrun|moon|rush)(\s|$)|\s(-r|-F|--recursive|--filter|--parallel|--workspaces?|-ws?)(\s|=|$)|\byarn\s+workspaces?\s/;

/** What a folder that is an app by itself has: a page, or a framework's routes folder. */
const APP_ENTRIES = ["index.html", "public/index.html", "app", "pages", "src/app", "src/pages", "src/routes", "app/routes"];

/** True when the root of a workspace is a real app of its own, not just the place the others are started from. See the file header. */
export function rootIsApp(app: WorkspaceApp, fs: WorkspaceFs): boolean {
  if (app.dev.source !== "script" || ORCHESTRATOR.test(app.dev.command)) return false;
  return APP_ENTRIES.some((entry) => {
    try {
      return fs.exists(path.join(app.dir, entry));
    } catch {
      return false;
    }
  });
}

const unscoped = (name: string): string => name.replace(/^@[^/]+\//, "");
const sameDir = (a: string, b: string): boolean => path.resolve(a) === path.resolve(b);

/** The apps `wanted` (a package name or a folder) names: none, one, or several when it is ambiguous. */
export function matchApps(apps: readonly WorkspaceApp[], workspace: Workspace, cwd: string, wanted: string): WorkspaceApp[] {
  const text = wanted.trim();
  if (!text) return [];
  const byName = apps.filter((a) => a.name === text);
  if (byName.length) return byName;
  const byDir = apps.filter((a) => sameDir(a.dir, path.resolve(cwd, text)) || sameDir(a.dir, path.resolve(workspace.root, text)));
  if (byDir.length) return byDir;
  return apps.filter((a) => unscoped(a.name) === text);
}

/** Decide which folder is the project, without asking. See the file header. Throws `PickError` for a bad `--app`. */
export function resolveApp(opts: ResolveOptions): ResolvedApp {
  const fs = opts.fs ?? nodeWorkspaceFs;
  const cwd = opts.cwd;
  const workspace = findWorkspace(cwd, fs);
  const all = listApps(workspace, fs).filter((a) => workspace.single || a.path !== "." || rootIsApp(a, fs));
  // A package Inspa can't place (an Expo app, an email previewer) is not offered beside ones it can open.
  const placed = all.filter((a) => a.framework !== "unknown");
  const apps = placed.length && opts.app === undefined ? placed : all;
  /** At the root of a workspace with apps, the root is never taken without asking. */
  const silent = (a: WorkspaceApp): boolean => workspace.single || a.path !== "." || apps.length === 1;

  if (opts.app !== undefined) {
    const matches = matchApps(apps, workspace, cwd, opts.app);
    if (matches.length === 1) return { kind: "dir", dir: matches[0]!.dir, app: matches[0]!, workspace, how: "flag" };
    if (!apps.length) throw new PickError(`--app ${opts.app}: Inspa found no runnable React app in ${workspace.root}.`);
    const why = matches.length ? `matches ${matches.length} apps` : `is not one of the apps in ${workspace.root}`;
    throw new PickError(`--app ${opts.app} ${why}. Pass a name or a folder from this list:\n${formatApps(matches.length ? matches : apps)}`);
  }

  const here = apps.find((a) => sameDir(a.dir, cwd));
  if (here && silent(here)) return { kind: "dir", dir: cwd, app: here, workspace, how: "cwd" };
  const atWorkspaceRoot = !workspace.single && sameDir(workspace.root, cwd) && apps.length > 0;
  if (!here && !atWorkspaceRoot && detectProject(cwd, fs).framework !== "unknown") return { kind: "dir", dir: cwd, app: null, workspace, how: "cwd" };
  const around = apps.find((a) => a.current && !sameDir(a.dir, cwd));
  if (around && silent(around)) return { kind: "dir", dir: around.dir, app: around, workspace, how: "inside" };
  if (apps.length === 0) return { kind: "dir", dir: cwd, app: null, workspace, how: "cwd" };
  if (apps.length === 1) return { kind: "dir", dir: apps[0]!.dir, app: apps[0]!, workspace, how: "only" };

  const last = readRememberedApp(opts.file ?? rememberedAppsPath(), workspace.root);
  return { kind: "choose", workspace, apps, remembered: (last !== null && apps.find((a) => a.path === last)) || null };
}

/** How many times a wrong answer is asked again before the pick fails. */
export const MAX_ASKS = 3;

/** Decide which folder is the project; ask when the workspace has several apps. See the file header. */
export async function pickApp(opts: PickOptions): Promise<PickedApp> {
  const file = opts.file ?? rememberedAppsPath();
  const resolved = resolveApp({ ...opts, file });
  if (resolved.kind === "dir") {
    const { app, workspace } = resolved;
    if (app && resolved.how !== "cwd") opts.out(`Opening ${app.name} (${app.path})\n`);
    if (app && resolved.how === "flag" && !workspace.single) rememberApp(file, workspace.root, app.path);
    return resolved;
  }

  const { workspace, apps, remembered } = resolved;
  if (!opts.ask) {
    const example = /^[\w@./-]+$/.test(apps[0]!.name) ? apps[0]!.name : apps[0]!.path;
    throw new PickError(
      `This workspace (${workspace.root}) has ${apps.length} apps, and there is no terminal to ask which one to open:\n` +
        `${formatApps(apps, { remembered })}\n` +
        `Pass one with --app <name|path>, for example: inspa --app ${example}`,
    );
  }

  opts.out(`This workspace has ${apps.length} apps:\n${formatApps(apps, { numbered: true, remembered })}\n`);
  const question = remembered ? `Which app? [${apps.indexOf(remembered) + 1}] ` : `Which app? (1-${apps.length}) `;
  for (let attempt = 0; attempt < MAX_ASKS; attempt++) {
    let answer: string;
    try {
      answer = (await opts.ask(question)).trim();
    } catch {
      break; // the input closed before an answer
    }
    let chosen: WorkspaceApp | undefined;
    if (!answer) chosen = remembered ?? undefined;
    else if (/^\d+$/.test(answer)) chosen = apps[Number(answer) - 1];
    else {
      const matches = matchApps(apps, workspace, opts.cwd, answer);
      if (matches.length === 1) chosen = matches[0];
    }
    if (chosen) {
      rememberApp(file, workspace.root, chosen.path);
      opts.out(`Opening ${chosen.name} (${chosen.path})\n`);
      return { dir: chosen.dir, app: chosen, workspace, how: "asked" };
    }
    opts.out(`Type a number from 1 to ${apps.length}, or an app's name or folder.\n`);
  }
  throw new PickError(`No app was chosen. Pass one with --app <name|path>:\n${formatApps(apps, { remembered })}`);
}

/** Ask one question on the terminal and resolve with the typed line. Rejects when the input closes first. */
export async function askLine(question: string, input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): Promise<string> {
  const { createInterface } = await import("node:readline");
  const rl = createInterface({ input, output });
  return new Promise<string>((done, fail) => {
    let answered = false;
    rl.once("close", () => {
      if (!answered) fail(new Error("no answer"));
    });
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      done(answer);
    });
  });
}

const INSTALL: Record<Workspace["packageManager"], string> = { npm: "npm install", pnpm: "pnpm install", yarn: "yarn install", bun: "bun install" };

/**
 * How a picked project with no dev script of its own is started, for `planDevServer` (`run` / `cannotStart`).
 *
 * - An Nx app (its dev server is a project.json or inferred target): the workspace's own Nx binary,
 *   `<root>/node_modules/.bin/nx run <project>:<target>`, at the workspace root. Never `npx`, `dlx` or
 *   `bunx`: those download and run a package that is not installed, and Inspa does not fetch code the
 *   project has not installed. Without that binary: `cannotStart` says Nx is not installed and how to install.
 * - An Nx project that is not an app (no `dev` or `serve` target that runs a dev server): `cannotStart`
 *   names the project, the targets it has, and `--url`.
 * - Anything else: `{}` (the project's own dev script, or the usual messages).
 * Nothing here runs anything; `cannotStart` is only shown when no dev server is found running.
 */
export function devStartFor(
  picked: Pick<PickedApp, "dir" | "app" | "workspace">,
  fs: WorkspaceFs = nodeWorkspaceFs,
  platform: NodeJS.Platform = process.platform,
): Pick<ConnectDeps, "run" | "cannotStart"> {
  const { app, workspace } = picked;
  const exists = (p: string): boolean => {
    try {
      return fs.exists(p);
    } catch {
      return false;
    }
  };
  /** The port for the `--url` example: the detected one, else a literal `port:` in the project's config (a project without a package.json has no detected port). */
  const portOf = (project: { port: number | null; configFile: string | null }): number => {
    if (project.port !== null) return project.port;
    try {
      const found = /\bport\s*:\s*(\d{2,5})\b/.exec((project.configFile && fs.readFile(project.configFile)) || "");
      if (found) return Number(found[1]);
    } catch {
      /* no config to read */
    }
    return 3000;
  };
  const urlHint = (project: { port: number | null; configFile: string | null }) => `${PASS_URL_HINT}: inspa --url http://localhost:${portOf(project)}`;
  if (app && app.dev.source !== "script") {
    const bin = path.join(workspace.root, "node_modules", ".bin", platform === "win32" ? "nx.cmd" : "nx");
    const target = `${app.name}:${app.dev.name}`;
    if (exists(bin)) return { run: { command: bin, args: ["run", target], cwd: workspace.root, label: `nx run ${target}` } };
    return {
      cannotStart:
        `Nx is not installed in this workspace: there is no node_modules/.bin/nx in ${workspace.root}, so Inspa can't run the Nx target ${target} that starts ${app.name}.\n` +
        `Install the workspace's dependencies first (${INSTALL[workspace.packageManager]} in ${workspace.root}), then run inspa again. Inspa never downloads Nx for you.\n` +
        `Or ${urlHint(app.project)}`,
    };
  }
  if (app || !workspace.tools.nx) return {};
  const pkg = workspace.packages.find((p) => sameDir(p.dir, picked.dir));
  if (!pkg || !exists(path.join(pkg.dir, "project.json"))) return {};
  const project = detectProject(pkg.dir, fs);
  if (project.devScript) return {};
  let targets: string[] = [];
  try {
    const parsed = parseJsonc(fs.readFile(path.join(pkg.dir, "project.json")) ?? "") as { targets?: unknown } | null;
    if (parsed && typeof parsed.targets === "object" && parsed.targets !== null) targets = Object.keys(parsed.targets);
  } catch {
    /* an unreadable project.json has no targets to name */
  }
  const has = targets.length ? `has the target${targets.length === 1 ? "" : "s"} ${targets.join(", ")}` : "has no targets in its project.json";
  return {
    cannotStart:
      `The Nx project ${pkg.name} (${pkg.path}) ${has}, and none of them is a dev server Inspa knows how to start.\n` +
      `It looks for a ${NX_DEV_TARGETS.map((t) => `"${t}"`).join(" or ")} target that runs a framework's dev server (Vite, Next.js, webpack, ...).\n` +
      `Add one, or ${urlHint(project)}`,
  };
}
