/**
 * The plan behind `inspa init` (#1442): which config file it would change and exactly how, worked
 * out without writing anything. The CLI (init.ts) prints the plan, asks, and only then applies it;
 * the UI (#1443) can show the same plan and apply it from a button.
 *
 * - `planInit(cwd)` reads the folder's vite.config (else its next.config), runs the codemod in
 *   memory and returns the files that would change, each with its before and after text and a
 *   unified diff, plus the install command for the project's package manager. It never writes.
 *   In a Next.js app (#1618) the plan also covers the file that loads the overlay: the root layout
 *   (App Router) and the custom App (Pages Router) get `<InspaScript />`; what can't be edited
 *   safely is listed in `manualSteps` with the lines to paste.
 * - `renderInitPlan(plan)` is the text shown to the user: a note per file that has uncommitted
 *   changes (or is outside git), then the diffs. `{ git: false }` leaves the git notes out.
 * - `applyInitPlan(plan)` writes exactly the `after` text of each file, and refuses when a file
 *   no longer holds the text the plan was made from.
 * - `unifiedDiff(name, before, after)` is the diff itself: standard unified format (`git apply`
 *   and `patch` accept it), three lines of context, line endings compared byte for byte.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  addInspaPlugin,
  addInspaScript,
  inspaScriptManual,
  NEXT_CLIENT_PACKAGE,
  newPagesApp,
  PLUGIN_PACKAGE,
  viteConfigFormat,
  type InspaScriptHost,
} from "@inspa/core";
import { detectProject, nodeDetectFs } from "./detect/index.js";
import { detectFramework, findViteConfig } from "./devserver.js";
import { addWithInspa, NEXT_CONFIG_FILES, NEXT_PACKAGE } from "./init-next.js";
import { detectPackageManager, type PackageManager } from "./launcher/package-manager.js";

// --- install command -----------------------------------------------------------------------------

/** How each package manager adds a dev dependency. */
const ADD_DEV: Readonly<Record<PackageManager, string>> = {
  npm: "npm install -D",
  pnpm: "pnpm add -D",
  yarn: "yarn add -D",
  bun: "bun add -d",
};

/** The install command once the plugin is on npm (#34), for an npm project. */
export const INSTALL_COMMAND = `npm install -D ${PLUGIN_PACKAGE}`;

/** This CLI package's root folder (src/ and dist/ both sit one level below it), symlinks resolved. */
export function defaultCliRoot(): string {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  try {
    return realpathSync(root);
  } catch {
    return root;
  }
}

/** A path as it is typed on a command line: quoted when it holds a space or a shell character. */
const shellPath = (path: string): string => (/[\s"'$`]/.test(path) ? JSON.stringify(path) : path);

/** The folder of workspace package `pkg` in the checkout this CLI runs from, or null when it runs from an install (or the folder is not that package). */
function checkoutPackageDir(pkg: string, folder: string, cliRoot: string): { dir: string; version: string } | null {
  if (cliRoot.split(/[\\/]/).includes("node_modules")) return null;
  const dir = resolve(cliRoot, "..", folder);
  try {
    const json = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string; version?: string };
    return json.name === pkg ? { dir, version: json.version ?? "0.0.0" } : null;
  } catch {
    return null;
  }
}

/**
 * The command that installs `pkg` as a dev dependency with `manager`. When this CLI runs from a
 * local checkout of the repo (not from a node_modules install), the package isn't on npm yet, so
 * point at the checkout's `packages/<folder>` by absolute path. Otherwise use the registry name.
 */
export function packageInstallCommand(pkg: string, folder: string, cliRoot: string, manager: PackageManager = "npm"): string {
  const local = checkoutPackageDir(pkg, folder, cliRoot);
  return `${ADD_DEV[manager]} ${local ? shellPath(local.dir) : pkg}`;
}

/** The command that installs the Vite plugin (see `packageInstallCommand`). */
export function installCommand(cliRoot: string = defaultCliRoot(), manager: PackageManager = "npm"): string {
  return packageInstallCommand(PLUGIN_PACKAGE, "vite-plugin", cliRoot, manager);
}

/** The command that installs @inspa/next as a linked folder or from the registry (see `packageInstallCommand`). */
export function nextInstallCommand(cliRoot: string, manager: PackageManager = "npm"): string {
  return packageInstallCommand(NEXT_PACKAGE, "next", cliRoot, manager);
}

/** How to install @inspa/next: the commands to run in order, and one sentence about them when they need it. */
export interface NextInstall {
  /** The commands, one per line (one command, or two when the checkout is packed first). */
  install: string;
  note?: string;
}

/** The file `npm pack` writes for a package: `@inspa/next` 0.0.0 → `inspa-next-0.0.0.tgz`. */
const tarballName = (pkg: string, version: string): string => `${pkg.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;

/** Where each package manager's package.json takes a forced version of a dependency's dependency. */
const OVERRIDE_FIELD: Readonly<Record<Exclude<PackageManager, "npm">, string>> = { pnpm: "pnpm.overrides", yarn: "resolutions", bun: "overrides" };

/** A workspace package of the checkout, as `npm pack` sees it. */
interface CheckoutPackage {
  name: string;
  dir: string;
  version: string;
}

/**
 * `pkg` and every `@inspa/*` package it depends on, directly or not (`dependencies` and
 * `optionalDependencies`), read from the package.json files of the checkout's `packages/*` folders:
 * each package after the ones it needs, so `pkg` comes last. Null when this CLI runs from an
 * install, or when one of them is not in the checkout. Nothing is hard-coded, so the next package
 * split is packed too (#673).
 */
export function checkoutClosure(pkg: string, cliRoot: string): CheckoutPackage[] | null {
  if (cliRoot.split(/[\\/]/).includes("node_modules")) return null;
  const packagesDir = resolve(cliRoot, "..");
  let folders: string[];
  try {
    folders = readdirSync(packagesDir).sort();
  } catch {
    return null;
  }
  const byName = new Map<string, CheckoutPackage & { deps: string[] }>();
  for (const folder of folders) {
    let json: { name?: string; version?: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };
    try {
      json = JSON.parse(readFileSync(join(packagesDir, folder, "package.json"), "utf8")) as typeof json;
    } catch {
      continue; // Not a package folder.
    }
    if (!json.name || byName.has(json.name)) continue;
    const deps = Object.keys({ ...json.dependencies, ...json.optionalDependencies }).filter((d) => d.startsWith("@inspa/"));
    byName.set(json.name, { name: json.name, dir: join(packagesDir, folder), version: json.version ?? "0.0.0", deps: deps.sort() });
  }
  const order: CheckoutPackage[] = [];
  const seen = new Set<string>();
  const visit = (name: string): boolean => {
    if (seen.has(name)) return true;
    seen.add(name);
    const entry = byName.get(name);
    if (!entry || !entry.deps.every(visit)) return false;
    order.push({ name: entry.name, dir: entry.dir, version: entry.version });
    return true;
  };
  return visit(pkg) ? order : null;
}

const COUNT_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

/**
 * The install of @inspa/next that works for this project's bundler (#1618).
 * - From an install of this CLI: the registry name.
 * - From a checkout, webpack: the checkout's folder, which the package manager links.
 * - From a checkout, Turbopack: Turbopack does not load a package whose real folder is outside the
 *   project, so a link gives `Can't resolve '@inspa/next/client'`. The checkout is packed into the
 *   project instead (`npm pack` of @inspa/next and every @inspa package it depends on, none of
 *   which is on a registry yet: `checkoutClosure`, #673) and all the tarballs are installed, which
 *   leaves real folders in node_modules.
 */
export function nextInstall(cliRoot: string, manager: PackageManager = "npm", turbopack = false): NextInstall {
  const next = checkoutPackageDir(NEXT_PACKAGE, "next", cliRoot);
  if (!next) return { install: `${ADD_DEV[manager]} ${NEXT_PACKAGE}` };
  const closure = turbopack ? checkoutClosure(NEXT_PACKAGE, cliRoot) : null;
  if (!closure) {
    return {
      install: `${ADD_DEV[manager]} ${shellPath(next.dir)}`,
      note: "This links the folder of your Inspa checkout, which works with webpack (`next dev` on Next 14 and 15). Turbopack cannot load a linked package: if you switch to it, run `inspa init` again for the install that works there.",
    };
  }
  const tarballs = closure.map((p) => `./${tarballName(p.name, p.version)}`);
  const install = `npm pack ${closure.map((p) => shellPath(p.dir)).join(" ")}\n${ADD_DEV[manager]} ${tarballs.join(" ")}`;
  const count = COUNT_WORDS[closure.length] ?? String(closure.length);
  const why = `Two commands, because this app runs on Turbopack, which cannot load a package linked from a folder outside the project: the first packs your Inspa checkout into ${count} .tgz files in this folder, the second installs them.`;
  if (manager === "npm") return { install, note: why };
  const deps = closure.flatMap((p, i) => (p.name === NEXT_PACKAGE ? [] : [{ name: p.name, tarball: tarballs[i] }]));
  if (deps.length === 0) return { install, note: why };
  const overrides = deps.map((d) => `"${d.name}": "file:${d.tarball}"`).join(", ");
  return {
    install,
    note: `${why} ${manager} looks for the Inspa packages ${NEXT_PACKAGE} depends on (${deps.map((d) => d.name).join(", ")}) in the registry, where they are not published yet: before the second command, add ${overrides} under \`${OVERRIDE_FIELD[manager]}\` in package.json.`,
  };
}

// --- unified diff --------------------------------------------------------------------------------

const CONTEXT = 3;
const NO_NEWLINE = "\\ No newline at end of file";

/** Lines with their terminators, so a line that gains or loses its final newline counts as changed. */
const linesOf = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

type Op = { kind: " " | "-" | "+"; line: string };

/** Line operations turning `a` into `b`: common prefix and suffix first, a longest common subsequence between. */
function lineOps(a: string[], b: string[]): Op[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const ops: Op[] = a.slice(0, start).map((line) => ({ kind: " ", line }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;
  if (n * m > 4_000_000) {
    // Far larger than any config file: show the middle as one replaced block.
    for (const line of midA) ops.push({ kind: "-", line });
    for (const line of midB) ops.push({ kind: "+", line });
  } else {
    // lcs[i][j]: length of the longest common subsequence of midA[i..] and midB[j..].
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i]![j] = midA[i] === midB[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        ops.push({ kind: " ", line: midA[i]! });
        i++;
        j++;
      } else if (i < n && (j === m || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) ops.push({ kind: "-", line: midA[i++]! });
      else ops.push({ kind: "+", line: midB[j++]! });
    }
  }
  for (const line of a.slice(endA)) ops.push({ kind: " ", line });
  return ops;
}

/**
 * A unified diff of `before` → `after` for the file shown as `name`, or "" when they are equal.
 * Applying it to `before` (`git apply`, `patch -p1`) gives `after` byte for byte.
 */
export function unifiedDiff(name: string, before: string, after: string, create = false): string {
  if (before === after) return "";
  const ops = lineOps(linesOf(before), linesOf(after));
  // A new file is a diff from /dev/null, as git writes it.
  const out = [create ? "--- /dev/null" : `--- a/${name}`, `+++ b/${name}`];
  // Line numbers (1-based) of each op in the old and new file.
  let oldNo = 1;
  let newNo = 1;
  const at = ops.map((op) => {
    const here = { old: oldNo, new: newNo };
    if (op.kind !== "+") oldNo++;
    if (op.kind !== "-") newNo++;
    return here;
  });
  let i = 0;
  while (i < ops.length) {
    if (ops[i]!.kind === " ") {
      i++;
      continue;
    }
    // A hunk: from CONTEXT lines before this change to CONTEXT lines after the last change that is
    // within 2 * CONTEXT unchanged lines of the one before it.
    const from = Math.max(0, i - CONTEXT);
    let lastChange = i;
    for (let k = i + 1; k < ops.length && k - lastChange <= 2 * CONTEXT; k++) if (ops[k]!.kind !== " ") lastChange = k;
    const to = Math.min(ops.length, lastChange + CONTEXT + 1);
    const hunk = ops.slice(from, to);
    const oldCount = hunk.filter((op) => op.kind !== "+").length;
    const newCount = hunk.filter((op) => op.kind !== "-").length;
    // By convention an empty range names the line before it.
    const oldStart = oldCount ? at[from]!.old : at[from]!.old - 1;
    const newStart = newCount ? at[from]!.new : at[from]!.new - 1;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const op of hunk) {
      if (op.line.endsWith("\n")) out.push(op.kind + op.line.slice(0, -1));
      else out.push(op.kind + op.line, NO_NEWLINE);
    }
    i = to;
  }
  return `${out.join("\n")}\n`;
}

// --- the plan ------------------------------------------------------------------------------------

/**
 * Where a file stands in git: `clean` (committed, no changes), `modified` (uncommitted changes),
 * `untracked` (not committed yet), or `unknown` (not in a git repository, or git isn't installed).
 */
export type GitState = "clean" | "modified" | "untracked" | "unknown";

export function gitState(path: string): GitState {
  try {
    const r = spawnSync("git", ["status", "--porcelain", "--", basename(path)], {
      cwd: dirname(path),
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (r.status !== 0) return "unknown";
    if (!r.stdout.trim()) return "clean";
    return r.stdout.startsWith("??") ? "untracked" : "modified";
  } catch {
    return "unknown";
  }
}

/** One file `inspa init` would change. */
export interface InitFileChange {
  /** Absolute path. */
  path: string;
  /** The file's path from the plan's `cwd`, as shown (`next.config.mjs`, `app/layout.tsx`). */
  name: string;
  /** The file's text when the plan was made ("" for a file the plan creates). */
  before: string;
  /** True when the file does not exist yet and the plan creates it. */
  create?: boolean;
  /** The text `applyInitPlan` writes. */
  after: string;
  /** `unifiedDiff(name, before, after)` (from `/dev/null` for a file the plan creates). */
  diff: string;
  /** What the change does, one phrase each ("added `import inspa from ...`"). */
  edits: string[];
  git: GitState;
}

/** A change `inspa init` won't make by itself: the file, why, and the lines to paste. */
export interface InitManualStep {
  /** The file's path from the plan's `cwd`. */
  name: string;
  reason: string;
  manual: string;
}

export interface InitPlan {
  cwd: string;
  /** Which integration this folder gets: the Vite plugin, the Next.js wrapper, or neither. */
  target: "vite" | "next" | "none";
  /**
   * - `changes`: `files` lists what would be written.
   * - `already`: the config already uses Inspa; nothing to do.
   * - `manual`: nothing can be written: the config (or, in a Next.js app, the layout) has a shape the
   *   codemod won't edit; `reason` says why and `manual` holds the lines to paste (the first of `manualSteps`).
   * - `no-config`: no vite.config or next.config here (`target` is "next" when package.json depends on next).
   */
  status: "changes" | "already" | "manual" | "no-config";
  /** The config file found, whether or not it would change. */
  config?: { path: string; name: string };
  files: InitFileChange[];
  reason?: string;
  manual?: string;
  /**
   * Every change that is left to do by hand. A Next.js plan can have both: `files` it writes
   * (`status: "changes"`) and steps here for a file it won't edit.
   */
  manualSteps: InitManualStep[];
  /** Things to know that stop nothing (a Next.js project with no app/ or pages/ folder yet). */
  notes?: string[];
  /** The package to install (@inspa/vite-plugin or @inspa/next), when there is a target. */
  package?: string;
  /** The command that installs it with the project's package manager; two commands on two lines when a checkout is packed first (`nextInstall`). */
  install?: string;
  /** One sentence about `install`, when it needs one (a linked folder and Turbopack). */
  installNote?: string;
  packageManager: PackageManager;
}

export interface PlanInitOptions {
  /** This CLI's package root, for the install command (tests inject it). */
  cliRoot?: string | undefined;
}

/** The `"type"` field of the nearest package.json at or above `dir` (how Vite decides the module system of a `.js`/`.ts` config). */
export function nearestPackageType(dir: string): string | undefined {
  for (let at = dir; ; at = dirname(at)) {
    try {
      const type: unknown = (JSON.parse(readFileSync(join(at, "package.json"), "utf8")) as { type?: unknown }).type;
      return typeof type === "string" ? type : undefined;
    } catch {
      // No package.json here (or not JSON): look one folder up.
    }
    if (dirname(at) === at) return undefined;
  }
}

const PAGE_FILE = /\.(?:tsx|jsx|ts|js)$/;
const COMPONENT_EXTENSIONS = ["tsx", "jsx", "js", "ts"] as const;

/** `dir/<stem>.{tsx,jsx,js,ts}`, the first that exists. */
function componentFile(dir: string, stem: string): string | undefined {
  return COMPONENT_EXTENSIONS.map((ext) => join(dir, `${stem}.${ext}`)).find((file) => existsSync(file));
}

const entries = (dir: string) => {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

/** True when a Pages Router folder holds a page: any source file outside `api/`. */
function hasPages(dir: string, top = true): boolean {
  return entries(dir).some((entry) =>
    entry.isDirectory()
      ? !(top && entry.name === "api") && entry.name !== "node_modules" && hasPages(join(dir, entry.name), false)
      : PAGE_FILE.test(entry.name),
  );
}

/** The first file with extension `.jsx` in a folder tree (a JavaScript app that names its components `.jsx`). */
function usesJsxExtension(dir: string): boolean {
  return entries(dir).some((entry) =>
    entry.isDirectory() ? entry.name !== "node_modules" && usesJsxExtension(join(dir, entry.name)) : entry.name.endsWith(".jsx"),
  );
}

/**
 * The second half of a Next.js plan (#1618): `<InspaScript />` in the file that wraps every page.
 * App Router: `app/layout.*` (or, with none, the root layout of each route group, `app/(name)/layout.*`).
 * Pages Router: `pages/_app.*`, created when the app has pages and no custom App. `src/app` and
 * `src/pages` count when the root has no `app` or `pages`, as in Next. An app that already loads the
 * overlay from `instrumentation-client` needs nothing.
 */
export function planNextOverlay(cwd: string): { files: InitFileChange[]; manualSteps: InitManualStep[]; notes: string[] } {
  const files: InitFileChange[] = [];
  const manualSteps: InitManualStep[] = [];
  const notes: string[] = [];
  const shown = (path: string) => relative(cwd, path).split("\\").join("/");
  const read = (path: string) => readFileSync(path, "utf8");
  for (const base of [cwd, join(cwd, "src")]) {
    for (const ext of ["ts", "js", "mts", "mjs"]) {
      const file = join(base, `instrumentation-client.${ext}`);
      if (existsSync(file) && read(file).includes(NEXT_CLIENT_PACKAGE)) return { files, manualSteps, notes };
    }
  }
  const edit = (path: string, host: InspaScriptHost) => {
    const name = shown(path);
    const before = read(path);
    const result = addInspaScript(before, host, basename(path));
    if (result.reason) manualSteps.push({ name, reason: result.reason, manual: inspaScriptManual(host, name) });
    else if (result.changed)
      files.push({ path, name, before, after: result.source, diff: unifiedDiff(name, before, result.source), edits: result.edits, git: gitState(path) });
  };

  const appDir = [join(cwd, "app"), join(cwd, "src", "app")].find((dir) => existsSync(dir));
  const pagesDir = [join(cwd, "pages"), join(cwd, "src", "pages")].find((dir) => existsSync(dir));
  if (appDir) {
    const root = componentFile(appDir, "layout");
    const layouts = root
      ? [root]
      : entries(appDir)
          .filter((entry) => entry.isDirectory() && /^\(.+\)$/.test(entry.name))
          .map((entry) => componentFile(join(appDir, entry.name), "layout"))
          .filter((file): file is string => file !== undefined);
    for (const layout of layouts) edit(layout, "layout");
    if (layouts.length === 0) {
      const name = `${shown(appDir)}/layout.tsx`;
      manualSteps.push({
        name,
        reason: `Could not find the root layout (${shown(appDir)}/layout.tsx or .jsx/.js).`,
        manual: inspaScriptManual("layout", name),
      });
    }
  }
  if (pagesDir) {
    const custom = componentFile(pagesDir, "_app");
    if (custom) edit(custom, "app");
    else if (hasPages(pagesDir)) {
      const typescript = existsSync(join(cwd, "tsconfig.json"));
      const path = join(pagesDir, typescript ? "_app.tsx" : usesJsxExtension(pagesDir) ? "_app.jsx" : "_app.js");
      const name = shown(path);
      const after = newPagesApp(typescript);
      files.push({
        path,
        name,
        before: "",
        create: true,
        after,
        diff: unifiedDiff(name, "", after, true),
        edits: ["created it: Next's default App, plus `<InspaScript />`"],
        git: "clean",
      });
    }
  }
  if (!appDir && !pagesDir) {
    // Not an app that can run yet, so nothing is refused: say where the overlay goes once there is a layout.
    notes.push(
      `No app/ or pages/ folder here (or under src/) yet, so the overlay was not added. Once the app has a root layout or pages, run \`inspa init\` again, or add it by hand:\n\n${inspaScriptManual("layout", "app/layout.tsx")}\n\n${inspaScriptManual("app", "pages/_app.tsx")}\n`,
    );
  }
  return { files, manualSteps, notes };
}

/** Work out what `inspa init` would do in `cwd`. Reads only; never writes. */
export function planInit(cwd: string, options: PlanInitOptions = {}): InitPlan {
  const cliRoot = options.cliRoot ?? defaultCliRoot();
  const packageManager = detectPackageManager(cwd).name;
  const vitePath = findViteConfig(cwd);
  const nextName = vitePath ? undefined : NEXT_CONFIG_FILES.find((f) => existsSync(join(cwd, f)));
  const nextBase = () => {
    const how = nextInstall(cliRoot, packageManager, detectProject(cwd, nodeDetectFs).next?.turbopack ?? false);
    return { package: NEXT_PACKAGE, install: how.install, ...(how.note ? { installNote: how.note } : {}) };
  };
  if (!vitePath && !nextName) {
    if (detectFramework(cwd) !== "next") return { cwd, target: "none", status: "no-config", files: [], manualSteps: [], packageManager };
    return { cwd, target: "next", status: "no-config", files: [], manualSteps: [], ...nextBase(), packageManager };
  }
  const path = vitePath ?? join(cwd, nextName!);
  const name = basename(path);
  const before = readFileSync(path, "utf8");
  const result = vitePath ? addInspaPlugin(before, { format: viteConfigFormat(name, nearestPackageType(dirname(path))) }) : addWithInspa(before, name);
  const files: InitFileChange[] = [];
  const manualSteps: InitManualStep[] = [];
  const notes: string[] = [];
  if (result.reason) manualSteps.push({ name, reason: result.reason, manual: result.manual ?? "" });
  else if (result.changed)
    files.push({ path, name, before, after: result.source, diff: unifiedDiff(name, before, result.source), edits: result.edits, git: gitState(path) });
  if (!vitePath) {
    const overlay = planNextOverlay(cwd);
    files.push(...overlay.files);
    manualSteps.push(...overlay.manualSteps);
    notes.push(...overlay.notes);
  }
  const first = manualSteps[0];
  return {
    cwd,
    target: vitePath ? "vite" : "next",
    status: files.length > 0 ? "changes" : first ? "manual" : "already",
    config: { path, name },
    files,
    ...(first ? { reason: first.reason, manual: first.manual } : {}),
    manualSteps,
    ...(notes.length ? { notes } : {}),
    ...(vitePath ? { package: PLUGIN_PACKAGE, install: installCommand(cliRoot, packageManager) } : nextBase()),
    packageManager,
  };
}

/** What to say about a file's git state before changing it, or "" for a clean file. */
export function gitNote(file: Pick<InitFileChange, "name" | "git" | "create">): string {
  if (file.create) return `Note: ${file.name} does not exist yet; this creates it.\n`;
  switch (file.git) {
    case "modified":
      return `Note: ${file.name} has uncommitted changes. This change goes on top of them; commit or stash first to keep it separate.\n`;
    case "untracked":
      return `Note: ${file.name} is not committed to git yet, so git can't undo this change.\n`;
    case "unknown":
      return `Note: ${file.name} is not in a git repository, so git can't undo this change.\n`;
    case "clean":
      return "";
  }
}

const paint = (line: string): string => {
  const code = line.startsWith("@@") ? 36 : line.startsWith("+") ? 32 : line.startsWith("-") ? 31 : line.startsWith("\\") ? 2 : 0;
  return code ? `\x1b[${code}m${line}\x1b[0m` : line;
};

/**
 * The plan as shown before anything is written: per file, the git note (if any) and the unified diff.
 * With `git: false` (#1866) the notes about a file's git state are left out, so the text is the change only: what the
 * launcher's open answer shows a designer, who never reads git words (master doc › Terms). A file the plan creates keeps
 * its "does not exist yet" note, which says what the change is.
 */
export function renderInitPlan(plan: InitPlan, color = false, options: { git?: boolean } = {}): string {
  const git = options.git ?? true;
  return plan.files
    .map((f) => {
      const diff = color ? f.diff.split("\n").map(paint).join("\n") : f.diff;
      return `${git || f.create ? gitNote(f) : ""}${diff}`;
    })
    .join("\n");
}

/** A file changed between `planInit` and `applyInitPlan`; nothing was written. */
export class InitPlanStale extends Error {
  constructor(readonly file: string) {
    super(`${file} changed after the diff was shown`);
  }
}

/**
 * Write the plan: each file gets exactly its `after` text. Every file is checked first, and if any
 * no longer holds its `before` text (or a file the plan creates now exists) an `InitPlanStale` is
 * thrown and nothing is written.
 * Returns the paths written.
 */
export function applyInitPlan(plan: InitPlan): string[] {
  for (const f of plan.files) {
    let now: string | undefined;
    try {
      now = readFileSync(f.path, "utf8");
    } catch {
      now = undefined;
    }
    if (f.create ? now !== undefined : now !== f.before) throw new InitPlanStale(f.name);
  }
  for (const f of plan.files) {
    if (f.create) mkdirSync(dirname(f.path), { recursive: true });
    writeFileSync(f.path, f.after);
  }
  return plan.files.map((f) => f.path);
}
