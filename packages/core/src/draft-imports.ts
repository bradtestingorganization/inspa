/**
 * The draft import boundary (#135), from the master doc's drafts rules: "A draft may import the
 * app's tokens and components and nothing the app couldn't. The app never imports a draft; lint
 * enforces both directions."
 *
 * {@link checkDraftImports} is the check itself, so the lint rule (platform) and `inspa check` /
 * the design check (engine) call one function and agree. It only reads: a project with no
 * `inspa/` folder has no findings and nothing is written. Its callers (#392): the on-write check
 * after a draft is written (cli `draftImportWarning`, prototypes.ts, called from proposals-api.ts),
 * and `node packages/core/dist/draft-imports-cli.js <root>` for lint.
 *
 * - `app-imports-draft`: a source file outside `inspa/` whose import (a relative path, or a
 *   tsconfig `paths` / `baseUrl` alias) resolves into `inspa/`.
 * - `draft-imports-outside`: a file under `inspa/drafts/` importing something the app couldn't: a
 *   bare package not in the root `package.json` `dependencies` or `devDependencies`, a path through
 *   a `.inspa/` folder, or a path that leaves the project root. The app's own files (`src/`), files of the
 *   same draft, other drafts, Node built-ins and the app's declared packages pass.
 *
 * The format is in `docs/drafts.md`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import ts = require("typescript");
import { DESIGN_DRAFTS_DIR, findDesignWorkspace, isDraftName } from "./design-workspace.js";
import { SCRATCH_DIR } from "./scratch.js";

export type DraftImportRule = "app-imports-draft" | "draft-imports-outside";

export interface DraftImportFinding {
  /** The importing file, relative to the project root, with `/` separators. */
  file: string;
  /** 1-based line of the import specifier. */
  line: number;
  /** The specifier as written (`"../inspa/drafts/welcome/A"`, `"left-pad"`). */
  specifier: string;
  rule: DraftImportRule;
}

/** Files whose imports are read: the extensions TypeScript's pre-processor understands. */
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;
/** Folders never read, git-ignored or not. */
const SKIP_DIRS = new Set(["node_modules", ".git", SCRATCH_DIR, "dist"]);
/** Extra folders skipped when the project is not a git repository, so there is no `.gitignore` to ask. */
const NO_GIT_SKIP_DIRS = new Set([".next", ".turbo", ".svelte-kit", "build", "coverage", "out"]);
const PROBE_EXT = ["", ".ts", ".tsx", ".d.ts", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];
const BUILTINS = new Set(builtinModules);

/** Each rule in one line, as `inspa`'s CLI and a Pro step warning print it after the finding. */
export const DRAFT_IMPORT_RULE_TEXT: Readonly<Record<DraftImportRule, string>> = {
  "app-imports-draft": "the app never imports a draft",
  "draft-imports-outside": "a draft imports only what the app could: its own files and declared packages",
};

/** One finding as one line: `file:line specifier (rule: why)`. */
export function formatDraftImportFinding(f: DraftImportFinding): string {
  return `${f.file}:${f.line} ${f.specifier} (${f.rule}: ${DRAFT_IMPORT_RULE_TEXT[f.rule]})`;
}

export interface CheckDraftImportsOptions {
  /**
   * Only the findings about this one draft (a folder name under `inspa/drafts/`): its own files'
   * imports, and app files whose import resolves into its folder. The on-write check after a take or
   * a proposal is written uses it (#392). A name that isn't a draft name finds nothing.
   */
  draft?: string;
}

/**
 * Every import across the draft boundary under `root`, sorted by file and line. Reads only; returns
 * `[]` when the project has no `inspa/` folder.
 */
export function checkDraftImports(root: string, options: CheckDraftImportsOptions = {}): DraftImportFinding[] {
  const top = path.resolve(root);
  const workspace = findDesignWorkspace(top);
  if (!workspace) return [];
  if (options.draft !== undefined && !isDraftName(options.draft)) return [];
  const draftsDir = path.join(workspace, DESIGN_DRAFTS_DIR);
  const only = options.draft === undefined ? undefined : path.join(draftsDir, options.draft);
  const aliases = readAliases(top);
  const declared = declaredPackages(top);

  const findings: DraftImportFinding[] = [];
  for (const rel of sourceFiles(top)) {
    const abs = path.join(top, rel);
    const inWorkspace = isWithin(abs, workspace);
    const inDraft = isWithin(abs, draftsDir);
    // Workspace files outside drafts/ (a README, canvas.json) hold no code; nothing to check.
    if (inWorkspace && !inDraft) continue;
    // One draft: its own files, and the app's (their imports into it are kept below). Other drafts are skipped.
    if (only && inDraft && !isWithin(abs, only)) continue;
    let text: string;
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    for (const ref of ts.preProcessFile(text, true, true).importedFiles) {
      const specifier = ref.fileName;
      const target = resolveTarget(specifier, path.dirname(abs), aliases);
      let rule: DraftImportRule | undefined;
      if (inDraft) {
        if (target) {
          if (!isWithin(target, top) || inScratch(path.relative(top, target))) rule = "draft-imports-outside";
        } else if (!isAllowedPackage(specifier, declared)) {
          rule = "draft-imports-outside";
        }
      } else if (target && isWithin(target, workspace) && (!only || isWithin(target, only))) {
        rule = "app-imports-draft";
      }
      if (rule) findings.push({ file: rel, line: lineOf(text, ref.pos), specifier, rule });
    }
  }
  return findings.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
}

/**
 * Where `specifier`, imported from `fromDir`, points on disk (absolute), with the same rules the check
 * uses: relative and absolute paths, then the root tsconfig/jsconfig `paths` and `baseUrl`, then package.json's own
 * `imports` (`#components/*`). Undefined
 * for a package import. The blank-draft writer (`draft-blank.ts`) resolves through this, so the code it
 * writes and the check that reads it agree.
 */
export function resolveDraftImport(root: string, specifier: string, fromDir: string): string | undefined {
  return draftImportResolver(root)(specifier, fromDir);
}

/** {@link resolveDraftImport} for many imports of one project: its aliases are read once. */
export function draftImportResolver(root: string): (specifier: string, fromDir: string) => string | undefined {
  const aliases = readAliases(path.resolve(root));
  return (specifier, fromDir) => resolveTarget(specifier, fromDir, aliases);
}

/** True when `p` is `dir` or inside it. */
function isWithin(p: string, dir: string): boolean {
  const rel = path.relative(dir, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** True when a root-relative path goes through a `.inspa/` folder: the root's caches, or one a draft path names by mistake. */
function inScratch(rel: string): boolean {
  return rel.split(path.sep).includes(SCRATCH_DIR);
}

function lineOf(text: string, pos: number): number {
  let line = 1;
  for (let i = 0; i < pos && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** Root-relative source files, `/`-separated: git's view (tracked plus untracked, not ignored) when it has one, else a walk. */
function sourceFiles(top: string): string[] {
  const keep = (rel: string) => SOURCE_EXT.test(rel) && !rel.split("/").some((seg) => SKIP_DIRS.has(seg));
  const listed = gitFiles(top);
  if (listed)
    return [...new Set(listed)]
      .filter(keep)
      .filter((rel) => isFile(path.join(top, rel)))
      .sort();
  const out: string[] = [];
  const walk = (dir: string, rel: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !NO_GIT_SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), childRel);
      } else if (e.isFile() && keep(childRel)) out.push(childRel);
    }
  };
  walk(top, "");
  return out.sort();
}

function gitFiles(top: string): string[] | undefined {
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: top,
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 256 * 1024 * 1024,
    });
    return out.toString("utf8").split("\0").filter(Boolean);
  } catch {
    return undefined;
  }
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

interface Aliases {
  /** `compilerOptions.paths` patterns, then package.json's `imports`, each with its substitutions as absolute paths (holding `*` where the pattern does). */
  paths: { prefix: string; suffix: string; wildcard: boolean; targets: string[] }[];
  /** `compilerOptions.baseUrl`, absolute, when set. */
  baseUrl?: string;
}

type Alias = Aliases["paths"][number];

function aliasOf(pattern: string, targets: string[]): Alias {
  const star = pattern.indexOf("*");
  return {
    prefix: star < 0 ? pattern : pattern.slice(0, star),
    suffix: star < 0 ? "" : pattern.slice(star + 1),
    wildcard: star >= 0,
    targets,
  };
}

/** Longest prefix first, as TypeScript and Node match. */
const longestFirst = (aliases: Alias[]) => aliases.sort((a, b) => b.prefix.length - a.prefix.length);

/** The project's own files a package.json `imports` value names, through its conditions; one that names a package gives none. */
function importTargets(value: unknown): string[] {
  if (typeof value === "string") return value.startsWith("./") ? [value] : [];
  return value && typeof value === "object" ? Object.values(value).flatMap(importTargets) : [];
}

/** The root package.json's `imports` (`"#components/*": "./src/components/*.tsx"`), which Inspa writes for shadcn/ui's parts. */
function readPackageImports(top: string): Alias[] {
  let imports: unknown;
  try {
    imports = (JSON.parse(readFileSync(path.join(top, "package.json"), "utf8")) as { imports?: unknown } | null)?.imports;
  } catch {
    return [];
  }
  if (!imports || typeof imports !== "object") return [];
  const out: Alias[] = [];
  for (const [pattern, value] of Object.entries(imports)) {
    const targets = importTargets(value).map((t) => path.resolve(top, t));
    if (pattern.startsWith("#") && targets.length) out.push(aliasOf(pattern, targets));
  }
  return longestFirst(out);
}

/** The project's path aliases: the root tsconfig's (or jsconfig's), then package.json's `imports`. */
function readAliases(top: string): Aliases {
  const config = readConfigAliases(top);
  return { ...config, paths: [...config.paths, ...readPackageImports(top)] };
}

/** The root tsconfig's (or jsconfig's) path aliases, `extends` followed, through the compiler API. */
function readConfigAliases(top: string): Aliases {
  const configPath = ["tsconfig.json", "jsconfig.json"].map((f) => path.join(top, f)).find((f) => existsSync(f));
  if (!configPath) return { paths: [] };
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  if (read.error || !read.config) return { paths: [] };
  // Only the options matter here; skip the file-system scan the full parse would do.
  const parsed = ts.parseJsonConfigFileContent({ ...read.config, files: [], include: [] }, ts.sys, path.dirname(configPath));
  const { baseUrl, paths } = parsed.options;
  const base = baseUrl ?? (parsed.options.pathsBasePath as string | undefined) ?? path.dirname(configPath);
  const found = Object.entries(paths ?? {}).map(([pattern, targets]) =>
    aliasOf(
      pattern,
      targets.map((t) => path.resolve(base, t)),
    ),
  );
  return { paths: longestFirst(found), baseUrl };
}

/**
 * Where a specifier points on disk, absolute, or `undefined` for a package (bare) import. Relative
 * and absolute paths resolve against the importing folder; an alias against its target (the
 * first that exists, else the first); a bare name against `baseUrl` only when a file is there.
 */
function resolveTarget(specifier: string, fromDir: string, aliases: Aliases): string | undefined {
  if (specifier.startsWith(".") || path.isAbsolute(specifier)) return path.resolve(fromDir, specifier);
  for (const alias of aliases.paths) {
    let rest: string;
    if (alias.wildcard) {
      if (!specifier.startsWith(alias.prefix) || !specifier.endsWith(alias.suffix)) continue;
      if (specifier.length < alias.prefix.length + alias.suffix.length) continue;
      rest = specifier.slice(alias.prefix.length, specifier.length - alias.suffix.length);
    } else {
      if (specifier !== alias.prefix) continue;
      rest = "";
    }
    const candidates = alias.targets.map((t) => t.replace("*", rest));
    return candidates.find(probe) ?? candidates[0];
  }
  if (aliases.baseUrl) {
    const candidate = path.resolve(aliases.baseUrl, specifier);
    if (probe(candidate)) return candidate;
  }
  return undefined;
}

/** True when `p`, `p` with a source extension, or `p/index.*` exists. */
function probe(p: string): boolean {
  if (PROBE_EXT.some((ext) => existsSync(p + ext))) return true;
  return PROBE_EXT.slice(1).some((ext) => existsSync(path.join(p, `index${ext}`)));
}

/** The root `package.json`'s `dependencies` and `devDependencies` names. */
function declaredPackages(top: string): Set<string> {
  try {
    const pkg = JSON.parse(readFileSync(path.join(top, "package.json"), "utf8")) as Record<string, unknown>;
    const names = new Set<string>();
    for (const field of ["dependencies", "devDependencies"]) {
      const deps = pkg[field];
      if (deps && typeof deps === "object") for (const name of Object.keys(deps)) names.add(name);
    }
    return names;
  } catch {
    return new Set();
  }
}

/** `@scope/name/sub` → `@scope/name`; `name/sub` → `name`. */
function packageName(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

function isAllowedPackage(specifier: string, declared: Set<string>): boolean {
  if (specifier.startsWith("node:") || BUILTINS.has(specifier) || BUILTINS.has(packageName(specifier))) return true;
  return declared.has(packageName(specifier));
}
