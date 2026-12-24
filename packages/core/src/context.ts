/**
 * Context builder: everything the agent needs to edit the selected element in
 * place — the exact file/line/component, the surrounding source, the enclosing
 * component, and the project's design system (tokens + shared components).
 *
 * Pure Node (fs/path), no parser dependency: component boundaries are found
 * with a lightweight declaration scan + brace matching, which is good enough to
 * hand the agent the right region; the agent still reads the real file.
 */
import { dtcgObjectToCss, hasPropertyRef, resolveDtcgRefs } from "./dtcg-values.js";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DesignToken, EditContext, MentionRefs } from "@inspa/agents";
import { describeMentions } from "@inspa/agents";

/** Moved to `@inspa/agents` (#200) with the edit prompt, which builds on it. */
export { describeMentions } from "@inspa/agents";
import { resolveSource } from "./source-resolve.js";
import { FileCache, fileStamp } from "./file-cache.js";
import { isTailwindV4Css, parseTailwindTheme, stripTailwindTheme } from "./tailwind-tokens.js";
import { parseCssTokenPlaces, resolveTokenPlaces, scanCssTokenDeclarations, type ThemedToken, type TokenPlaces } from "./token-themes.js";

/** Optional `inspa.config.json` at the project root. */
export interface InspaConfig {
  /** Token files (relative to root): `.json` or `.css`. Overrides discovery. */
  tokens?: string[];
  /**
   * TK-4 (#1693), from `"tokens": { "source": [...], "generated": [...] }`: token files that are the source of truth
   * (edits land here) and files built from them (never edited alone). Both are read on top of discovery.
   */
  tokenSource?: string[];
  tokenGenerated?: string[];
  /** Directories (relative to root) holding shared components. Default `["src/components"]`. */
  components?: string[];
  /** Lines of context on each side of the selected line. Default 15. */
  contextLines?: number;
  /** Asset drop (#296): folder (relative to root) new icons/images go in. Default: detected (see assets.ts). */
  assets?: string;
  /** Saved prompts the team shares (#295), shown in the Prompt panel. */
  recipes?: Recipe[];
  /** Designer scope (#737): which files designer edits may touch (see designer-scope.ts). */
  designerScope?: DesignerScope;
  /**
   * Wireframe kit (#649, master doc › Decisions › Wireframe kit): a project with its own component library opts in to
   * the kit's WF-* parts in blank drafts too. A draft with no library of its own always has them. Default false.
   */
  wireframeKit?: boolean;
  /**
   * Frame status (FR-8, #442): the app's own sign-in pages (`["/account/enter"]`), on top of the ones inspa knows
   * (`/login`, `/sign-in`, `/auth…`). A page redirected to one of these shows "Sign in" on its frame. Matched on the
   * exact path, no query, a trailing `/` not counting.
   */
  signInRoutes?: string[];
}

/** `designerScope` in `inspa.config.json` (#737): root-relative globs. */
export interface DesignerScope {
  /** Files designer edits may change. Empty or absent: everything not denied. */
  allow?: string[];
  /** Files designer edits may never change, even when allowed. */
  deny?: string[];
}

/** What a recipe expects to act on (#1381): one selected element, the open screen, or the whole session. */
export const RECIPE_SCOPES = ["element", "screen", "session"] as const;
export type RecipeScope = (typeof RECIPE_SCOPES)[number];

/** Checks a recipe asks for after its change (#1381): the Design Check and the accessibility check. */
export const RECIPE_CHECKS = ["design", "accessibility"] as const;
export type RecipeCheck = (typeof RECIPE_CHECKS)[number];

/**
 * A saved prompt (#295): `{ "name": "Tighten spacing", "prompt": "Use the 8px spacing scale" }`.
 * It can also carry the scope it expects and the checks to run after it (#1381):
 * `{ "name": "Empty state", "prompt": "…", "scope": "screen", "checks": ["design", "accessibility"] }`.
 * Both are optional, so recipes written before #1381 stay valid.
 */
export interface Recipe {
  name: string;
  prompt: string;
  /** What it expects to act on. Absent: whatever is selected (as before #1381). */
  scope?: RecipeScope;
  /** Checks to run after its change, in this order, without duplicates. */
  checks?: RecipeCheck[];
}

export interface TokenSet {
  /** Token files that were read, relative to root (POSIX). */
  files: string[];
  /** `file` is always set here (relative to root, POSIX). */
  tokens: Array<DesignToken & { file: string }>;
}

export interface DesignSystemComponent {
  name: string;
  /** Relative to root (POSIX). */
  file: string;
  line: number;
}

export interface BuildContextOptions {
  /** Absolute project root. All file access is confined to it. */
  root: string;
  /** Stamped location, e.g. `src/billing/InvoiceTable.tsx:42:5`. */
  src: string;
  /** Component name from `data-inspa-component`, if known. */
  component?: string;
  /** Serialisable props of the selected element, if known. */
  props?: Record<string, unknown>;
  /** Overrides `contextLines` from config. */
  contextLines?: number;
  /** The designer's prompt: its `@name` mentions become structured references (#424). */
  prompt?: string;
}

/** What `buildContext` returns: the full context for the selected element. */
export interface ElementContext {
  /** Relative to root (POSIX). */
  file: string;
  line: number;
  column?: number;
  component?: string;
  props?: Record<string, unknown>;
  /** ±N lines around `line`, each prefixed with its number; the selected line is marked with `>`. */
  surroundingSource: string;
  /** 1-based line number of the first line of `surroundingSource`. */
  surroundingStartLine: number;
  /** Source of the enclosing component (numbered), or undefined if none was found. */
  componentSource?: { name: string; startLine: number; endLine: number; source: string };
  tokens: TokenSet;
  designSystem: { components: DesignSystemComponent[] };
  /** Tokens and components the prompt names with `@name` (#424), if any. */
  mentions?: MentionRefs;
}

/**
 * Prompt @ mentions (#424): resolve `@name` in the prompt against the project's tokens
 * (`@color-accent` or `@--color-accent` → `--color-accent`) and shared components
 * (`@Button`). Exact names first; a trailing `.`/`-` (end of sentence) is ignored.
 * Unknown names are left as plain text. Undefined when nothing resolves.
 */
export function extractMentions(
  prompt: string,
  tokens: readonly DesignToken[],
  components: readonly { name: string; file: string; line?: number }[],
): MentionRefs | undefined {
  const out: MentionRefs = { tokens: [], components: [] };
  const seen = new Set<string>();
  const re = /(^|[\s([{"'`])@([A-Za-z0-9_.-]+)/g;
  for (let m = re.exec(prompt); m; m = re.exec(prompt)) {
    const raw = m[2]!;
    for (const name of [raw, raw.replace(/[.-]+$/, "")]) {
      if (!name) continue;
      const bare = name.replace(/^--/, "");
      const token = tokens.find((t) => t.name === name || t.name === `--${bare}`);
      if (token) {
        if (!seen.has(`t:${token.name}`)) {
          seen.add(`t:${token.name}`);
          out.tokens.push({ name: token.name, value: token.value, ...(token.file ? { file: token.file } : {}) });
        }
        break;
      }
      const comp = components.find((c) => c.name === name);
      if (comp) {
        if (!seen.has(`c:${comp.name}`)) {
          seen.add(`c:${comp.name}`);
          out.components.push({ name: comp.name, file: comp.file, ...(comp.line !== undefined ? { line: comp.line } : {}) });
        }
        break;
      }
    }
  }
  return out.tokens.length || out.components.length ? out : undefined;
}

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".inspa"]);
const DEFAULT_CONTEXT_LINES = 15;

/** Thrown for paths that escape the project root. */
export class PathOutsideRootError extends Error {
  constructor(p: string) {
    super(`Path is outside the project root: ${JSON.stringify(p)}`);
    this.name = "PathOutsideRootError";
  }
}

const toPosix = (p: string) => p.replace(/\\/g, "/");

/**
 * Resolve `rel` against `root`, rejecting anything that escapes it (`..`,
 * absolute paths elsewhere, or symlinks pointing out). Returns the absolute path.
 */
export function resolveInsideRoot(root: string, rel: string): string {
  if (rel.includes("\0")) throw new PathOutsideRootError(rel);
  const rootAbs = path.resolve(root);
  const abs = path.resolve(rootAbs, rel);
  const inside = (r: string, p: string) => {
    const relative = path.relative(r, p);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  };
  if (!inside(rootAbs, abs)) throw new PathOutsideRootError(rel);
  if (existsSync(abs)) {
    const realRoot = realpathSync(rootAbs);
    if (!inside(realRoot, realpathSync(abs))) throw new PathOutsideRootError(rel);
  }
  return abs;
}

/** Read `inspa.config.json` from root, or `{}` if absent. Throws on invalid JSON. */
export function loadConfig(root: string): InspaConfig {
  const file = path.join(root, "inspa.config.json");
  if (!existsSync(file)) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`Invalid inspa.config.json: ${(err as Error).message}`, { cause: err });
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid inspa.config.json: expected an object");
  }
  const cfg = raw as Record<string, unknown>;
  const strArray = (k: string) => {
    const v = cfg[k];
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) {
      throw new Error(`Invalid inspa.config.json: "${k}" must be an array of strings`);
    }
    return v as string[];
  };
  const out: InspaConfig = {};
  // `tokens` is a list of files (overrides discovery), or `{ files?, source?, generated? }` (TK-4, #1693).
  const tokenCfg = cfg.tokens;
  if (tokenCfg && typeof tokenCfg === "object" && !Array.isArray(tokenCfg)) {
    const t = tokenCfg as Record<string, unknown>;
    for (const [k, into] of [
      ["files", "tokens"],
      ["source", "tokenSource"],
      ["generated", "tokenGenerated"],
    ] as const) {
      const v = t[k];
      if (v === undefined) continue;
      if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) {
        throw new Error(`Invalid inspa.config.json: "tokens.${k}" must be an array of strings`);
      }
      out[into] = v as string[];
    }
  }
  const tokens = tokenCfg && typeof tokenCfg === "object" && !Array.isArray(tokenCfg) ? undefined : strArray("tokens");
  const components = strArray("components");
  if (tokens) out.tokens = tokens;
  if (components) out.components = components;
  const signInRoutes = strArray("signInRoutes");
  if (signInRoutes) out.signInRoutes = signInRoutes;
  if (cfg.contextLines !== undefined) {
    if (typeof cfg.contextLines !== "number" || !Number.isInteger(cfg.contextLines) || cfg.contextLines < 0) {
      throw new Error(`Invalid inspa.config.json: "contextLines" must be a non-negative integer`);
    }
    out.contextLines = cfg.contextLines;
  }
  if (cfg.assets !== undefined) {
    if (typeof cfg.assets !== "string" || !cfg.assets.trim()) {
      throw new Error(`Invalid inspa.config.json: "assets" must be a folder path`);
    }
    out.assets = cfg.assets.trim();
  }
  if (cfg.recipes !== undefined) out.recipes = parseRecipes(cfg.recipes);
  if (cfg.designerScope !== undefined) out.designerScope = parseDesignerScope(cfg.designerScope);
  if (cfg.wireframeKit !== undefined) {
    if (typeof cfg.wireframeKit !== "boolean") throw new Error(`Invalid inspa.config.json: "wireframeKit" must be true or false`);
    out.wireframeKit = cfg.wireframeKit;
  }
  return out;
}

function parseDesignerScope(v: unknown): DesignerScope {
  const bad = (msg: string) => new Error(`Invalid inspa.config.json: "designerScope" ${msg}`);
  if (!v || typeof v !== "object" || Array.isArray(v)) throw bad(`must be an object like { "allow": ["src/components/**"], "deny": [] }`);
  const raw = v as Record<string, unknown>;
  const out: DesignerScope = {};
  for (const k of Object.keys(raw)) if (k !== "allow" && k !== "deny") throw bad(`has an unknown key "${k}" (use "allow" and "deny")`);
  for (const k of ["allow", "deny"] as const) {
    const list = raw[k];
    if (list === undefined) continue;
    if (!Array.isArray(list) || !list.every((x) => typeof x === "string" && x.trim())) throw bad(`"${k}" must be an array of glob strings`);
    out[k] = (list as string[]).map((x) => x.trim());
  }
  return out;
}

function parseRecipes(v: unknown): Recipe[] {
  if (!Array.isArray(v)) throw new Error(`Invalid inspa.config.json: "recipes" must be an array of { "name", "prompt" } objects`);
  return v.map((r, i) => {
    if (!r || typeof r !== "object" || Array.isArray(r)) {
      throw new Error(`Invalid inspa.config.json: "recipes[${i}]" must be an object with "name" and "prompt" strings`);
    }
    const { name, prompt, scope, checks } = r as Record<string, unknown>;
    for (const [k, val] of [
      ["name", name],
      ["prompt", prompt],
    ] as const) {
      if (typeof val !== "string" || !val.trim()) {
        throw new Error(`Invalid inspa.config.json: "recipes[${i}].${k}" must be a non-empty string`);
      }
    }
    try {
      return { name: name as string, prompt: prompt as string, ...recipeExtras(scope, checks) };
    } catch (e) {
      throw new Error(`Invalid inspa.config.json: "recipes[${i}].${(e as Error).message}`, { cause: e });
    }
  });
}

/**
 * The optional parts of a recipe (#1381), validated: `scope` and `checks` (duplicates dropped, an
 * empty list left out). Throws with a message that starts with the key, e.g. `scope" must be …`.
 */
function recipeExtras(scope: unknown, checks: unknown): Pick<Recipe, "scope" | "checks"> {
  const out: Pick<Recipe, "scope" | "checks"> = {};
  if (scope !== undefined) {
    if (!(RECIPE_SCOPES as readonly unknown[]).includes(scope)) throw new Error(`scope" must be one of ${RECIPE_SCOPES.map((x) => `"${x}"`).join(", ")}`);
    out.scope = scope as RecipeScope;
  }
  if (checks !== undefined) {
    if (!Array.isArray(checks) || !checks.every((c) => (RECIPE_CHECKS as readonly unknown[]).includes(c))) {
      throw new Error(`checks" must be an array of ${RECIPE_CHECKS.map((x) => `"${x}"`).join(" and/or ")}`);
    }
    const list = RECIPE_CHECKS.filter((c) => checks.includes(c));
    if (list.length) out.checks = list;
  }
  return out;
}

/**
 * Save a prompt recipe into `inspa.config.json` (#295), creating the file if needed.
 * Every other key is kept as is and the file is written as 2-space JSON. A recipe with
 * the same name (case-insensitive) is replaced in place; otherwise it is appended.
 * `scope` and `checks` (#1381) are saved when given.
 * Throws on an invalid recipe or an invalid existing config. Returns all recipes.
 */
export function saveRecipe(root: string, recipe: Recipe): Recipe[] {
  const name = typeof recipe?.name === "string" ? recipe.name.trim() : "";
  const prompt = typeof recipe?.prompt === "string" ? recipe.prompt.trim() : "";
  if (!name) throw new Error(`A recipe needs a "name"`);
  if (!prompt) throw new Error(`A recipe needs a "prompt"`);
  let extras: Pick<Recipe, "scope" | "checks">;
  try {
    extras = recipeExtras(recipe.scope, recipe.checks);
  } catch (e) {
    throw new Error(`A recipe's "${(e as Error).message}`, { cause: e });
  }
  loadConfig(root); // refuse to rewrite a config that is already broken
  const file = path.join(root, "inspa.config.json");
  const raw = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : {};
  const list = Array.isArray(raw.recipes) ? [...(raw.recipes as Recipe[])] : [];
  const at = list.findIndex((r) => r.name.trim().toLowerCase() === name.toLowerCase());
  const saved: Recipe = { name, prompt, ...extras };
  if (at >= 0) list[at] = saved;
  else list.push(saved);
  raw.recipes = list;
  writeFileSync(file, JSON.stringify(raw, null, 2) + "\n");
  return list;
}

/** Walk `dir` recursively (skipping node_modules, .git, dist…), returning absolute file paths. */
function walk(dir: string, maxDepth = 8): string[] {
  const out: string[] = [];
  const visit = (d: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) visit(path.join(d, e.name), depth + 1);
      } else if (e.isFile()) {
        out.push(path.join(d, e.name));
      }
    }
  };
  visit(dir, 0);
  return out;
}

/** Files under `dir` (sorted, depth-limited), skipping node_modules, dist, build, coverage and dot-directories. */
export const walkProjectFiles = walk;

const isCssTokenFile = (name: string) => name === "tokens.css" || name === "theme.css" || name.endsWith(".tokens.css");

/** Where Next.js keeps its global stylesheet (#1217): App Router and Pages Router, with or without `src/`. */
const GLOBALS_CSS = new Set(["app/globals.css", "src/app/globals.css", "styles/globals.css", "src/styles/globals.css"]);

/**
 * The tokens of a Next.js `globals.css` (#1217): custom properties in `:root` or a theme
 * selector / `prefers-color-scheme` block the per-theme parser understands. Declarations
 * only in other rules (`.card { --x: … }`) are component-local, not tokens. `@theme`
 * blocks are left to the Tailwind reader (#749).
 */
function parseGlobalsCss(css: string): TokenPlaces[] {
  return parseCssTokenPlaces(stripTailwindTheme(css)).filter((t) => t.base !== undefined || Object.keys(t.themes).length > 0);
}

/** Parse CSS custom property declarations (`--name: value;`). */
export function parseCssTokens(css: string): Array<{ name: string; value: string }> {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Array<{ name: string; value: string }> = [];
  const re = /(--[A-Za-z0-9_-]+)\s*:\s*([^;{}]+);/g;
  for (let m = re.exec(stripped); m; m = re.exec(stripped)) {
    out.push({ name: m[1]!, value: m[2]!.trim() });
  }
  return out;
}

/**
 * Per-theme values of one W3C-style JSON token (#747): `$extensions.mode` (or
 * `.modes`) as `{ "dark": "#000" }`, string/number values only. Other shapes
 * (Tokens Studio theme sets, a sibling `dark` group mirroring the tree) are not
 * read: they are tool-specific, and a `dark` group already parses as
 * `--dark-…` tokens, which renaming would break. Those files get no `themes`.
 */
function jsonModes(obj: Record<string, unknown>, type?: string): Record<string, string> | undefined {
  const ext = obj.$extensions;
  if (!ext || typeof ext !== "object" || Array.isArray(ext)) return undefined;
  const e = ext as Record<string, unknown>;
  const modes = e.mode ?? e.modes;
  if (!modes || typeof modes !== "object" || Array.isArray(modes)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(modes)) {
    if (typeof v === "string" || typeof v === "number") out[k] = String(v);
    else {
      // DTCG 2025.10 object values (#1694), read by the token's $type.
      const css = dtcgObjectToCss(v, type);
      if (css !== undefined) out[k] = css;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Parse a tokens.json: flat (`{"color-accent": "#2b59ff"}`) or nested
 * (`{"color": {"accent": "#2b59ff"}}` / W3C `{"$value": …}` / `{"value": …}`).
 * Names become CSS custom properties: `--color-accent`.
 */
export function parseJsonTokens(json: unknown): ThemedToken[] {
  const out: ThemedToken[] = [];
  const visit = (node: unknown, prefix: string[], themes?: Record<string, string>, inherited?: string) => {
    if (typeof node === "string" || typeof node === "number") {
      if (prefix.length === 0) return;
      const name = prefix.join("-").replace(/^-+/, "");
      out.push(themes ? { name: `--${name}`, value: String(node), themes } : { name: `--${name}`, value: String(node) });
      return;
    }
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    const obj = node as Record<string, unknown>;
    // DTCG: $type is inherited from the nearest group that sets it (#1694).
    const type = typeof obj.$type === "string" ? obj.$type : inherited;
    for (const key of ["$value", "value"]) {
      const v = obj[key];
      if (typeof v === "string" || typeof v === "number") return visit(v, prefix, jsonModes(obj, type));
      // A DTCG 2025.10 colour / dimension object or a whole-token $ref (#1694).
      if (key === "$value" && v && typeof v === "object" && !Array.isArray(v)) {
        const css = dtcgObjectToCss(hasPropertyRef(v) ? resolveDtcgRefs(v, json) : v, type);
        if (css !== undefined) return visit(css, prefix, jsonModes(obj, type));
        return;
      }
    }
    for (const [k, v] of Object.entries(obj)) {
      if (k.startsWith("$")) continue;
      visit(v, [...prefix, k], undefined, type);
    }
  };
  visit(json, []);
  return out;
}

/**
 * Find the project's tokens. With `config.tokens`, reads exactly those files.
 * Otherwise discovers `tokens.css`, `*.tokens.css`, `theme.css` and
 * `tokens.json` anywhere under root (CSS first: it's what the app runs on),
 * then the `@theme` tokens of Tailwind v4 stylesheets (#749, see tailwind-tokens.ts),
 * then the `:root` / theme custom properties of a Next.js `globals.css` under `app/`,
 * `src/app/`, `styles/` or `src/styles/` (#1217; a file with none is not used).
 * An app with none of these (a Vite starter's `index.css`) has its other stylesheets' `:root` and theme properties read.
 * Tokens are deduplicated by name; the first file wins. CSS files are read
 * per theme (#747, ./token-themes.ts): `value` is the base (`:root`) value
 * whatever the block order, and `themes` holds the dark / other theme values.
 */
export function discoverTokens(root: string, config: InspaConfig = {}): TokenSet {
  let files: string[];
  // Tailwind v4 stylesheets (#749): only their @theme tokens are read.
  let tailwind = new Set<string>();
  let nextGlobals = new Set<string>();
  if (config.tokens) {
    files = config.tokens.map((f) => resolveInsideRoot(root, f));
  } else {
    const all = walk(root);
    const css = all.filter((f) => isCssTokenFile(path.basename(f)));
    const json = all.filter((f) => path.basename(f) === "tokens.json");
    const explicit = new Set([...css, ...json]);
    // Tailwind detection is cached per file by mtime + size too (#961).
    const detect = tailwindDetectCache(root);
    const isTw = (f: string) =>
      detect.get(f, () => {
        try {
          return isTailwindV4Css(readFileSync(f, "utf8"));
        } catch {
          return false;
        }
      }) === true;
    const tw = all.filter((f) => !explicit.has(f) && f.endsWith(".css") && isTw(f));
    detect.prune(new Set(all));
    tailwind = new Set(tw);
    // Next.js globals.css (#1217), after every other candidate so a tokens file wins a name.
    // One that is also a Tailwind v4 stylesheet keeps its place and is read both ways.
    const globals = all.filter((f) => GLOBALS_CSS.has(toPosix(path.relative(root, f))) && !explicit.has(f));
    nextGlobals = new Set(globals);
    files = [...css, ...json, ...tw, ...globals.filter((f) => !tailwind.has(f))];
    if (!files.length) {
      files = all.filter((f) => f.endsWith(".css"));
      nextGlobals = new Set(files);
    }
    // TK-4 (#1693): configured sources and generated files are token files too, wherever they are.
    for (const rel of [...(config.tokenGenerated ?? []), ...(config.tokenSource ?? [])]) {
      const abs = resolveInsideRoot(root, rel);
      if (existsSync(abs) && !files.includes(abs)) files.push(abs);
    }
  }
  // Per name, in first-seen order: the raw places across files, and the file of its first base value.
  const cache = tokenCache(root);
  // The merged set is reused while every file keeps its mtime + size (#961); callers get copies.
  const stamps = files.map((f) => fileStamp(f));
  const signature = stamps.every(Boolean) ? JSON.stringify([files, [...tailwind], stamps]) : undefined;
  const memo = tokenResults.get(path.resolve(root));
  if (signature && memo?.signature === signature) return copyTokenSet(memo.set);
  const merged = new Map<string, { places: TokenPlaces; file: string; hasBase: boolean }>();
  const used: string[] = [];
  for (const abs of files) {
    const rel = toPosix(path.relative(root, abs));
    // Parsed per file and reused while the file's mtime + size are unchanged (#961).
    const isTw = tailwind.has(abs);
    const isGlobals = nextGlobals.has(abs);
    const parsed = (isTw ? tailwindCache(root) : cache).get(abs, () => parseTokenFile(abs, rel, isTw, isGlobals));
    if (!parsed) throw new Error(`Token file not found: ${rel}`);
    // A Tailwind stylesheet with no @theme tokens, or a globals.css with no custom properties, is not a token file.
    if ((isTw || isGlobals) && parsed.length === 0) continue;
    used.push(rel);
    // The first file with a base value wins the base (and is the token's `file`);
    // themes merge, the first file to set a theme winning it, so a separate
    // `dark.tokens.css` adds the dark values instead of being dropped.
    for (const t of parsed) {
      const cur = merged.get(t.name);
      if (!cur) {
        merged.set(t.name, { places: { ...t, themes: { ...t.themes } }, file: rel, hasBase: t.base !== undefined });
        continue;
      }
      if (!cur.hasBase && t.base !== undefined) {
        cur.places.base = t.base;
        cur.file = rel;
        cur.hasBase = true;
      }
      for (const [id, v] of Object.entries(t.themes)) if (!(id in cur.places.themes)) cur.places.themes[id] = v;
    }
  }
  cache.prune(new Set(files.filter((f) => !tailwind.has(f))));
  tailwindCache(root).prune(tailwind);
  const tokens: TokenSet["tokens"] = [...merged.values()].map(({ places, file }) => ({ ...resolveTokenPlaces(places), file }));
  const set = { files: used, tokens };
  if (signature) tokenResults.set(path.resolve(root), { signature, set });
  return copyTokenSet(set);
}

/** Last merged token set per root, with the file list + stamps it was built from (#961). */
const tokenResults = new Map<string, { signature: string; set: TokenSet }>();

const copyTokenSet = (set: TokenSet): TokenSet => ({
  files: [...set.files],
  tokens: set.tokens.map((t) => (t.themes ? { ...t, themes: { ...t.themes } } : { ...t })),
});

function parseTokenFile(abs: string, rel: string, tailwind = false, nextGlobals = false): TokenPlaces[] {
  const text = readFileSync(abs, "utf8");
  if (tailwind) {
    // @theme values are base values (Tailwind has no per-theme @theme blocks); a theme block in the
    // same file (`.dark { --color-bg: … }`, `:root { @variant dark { … } }`) gives their other modes.
    const modes = new Map(parseCssTokenPlaces(text).map((p) => [p.name, p.themes]));
    const theme = parseTailwindTheme(text).map((t) => ({ name: t.name, base: t.value, themes: { ...(modes.get(t.name) ?? {}) }, fallback: t.value }));
    // A Next.js globals.css that is also a Tailwind v4 stylesheet is read both ways (#1217).
    return nextGlobals ? [...parseGlobalsCss(text), ...theme] : withThemeVariables(text, theme);
  }
  if (nextGlobals) return parseGlobalsCss(text);
  if (!abs.endsWith(".json")) return parseCssTokenPlaces(text);
  try {
    return parseJsonTokens(JSON.parse(text)).map((t) => ({ name: t.name, base: t.value, themes: t.themes ?? {}, fallback: t.value }));
  } catch (err) {
    throw new Error(`Invalid token file ${rel}: ${(err as Error).message}`, { cause: err });
  }
}

/**
 * A Tailwind v4 stylesheet's `@theme` tokens plus the variables behind them (#1885). The shadcn shape keeps the
 * value in `:root` with a `.dark` override and aliases it from `@theme inline { --color-surface: var(--surface) }`,
 * so `--surface` is read too, with its base and theme values, or the alias can't resolve per mode. Only variables
 * an `@theme` token reaches through `var()` (directly, inside `calc()`, or through another such variable) and that
 * sit in a base or theme block count: the stylesheet's other custom properties stay component-local, not tokens.
 * With any added, the tokens come back in source order (each by its first declaration in a known place).
 */
function withThemeVariables(css: string, theme: TokenPlaces[]): TokenPlaces[] {
  const own = new Set(theme.map((t) => t.name));
  const vars = new Map(
    parseCssTokenPlaces(stripTailwindTheme(css))
      .filter((p) => !own.has(p.name) && (p.base !== undefined || Object.keys(p.themes).length > 0))
      .map((p) => [p.name, p]),
  );
  const refs = (p: TokenPlaces) =>
    [p.base, ...Object.values(p.themes)].flatMap((v) => [...(v ?? "").matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)].map((m) => m[1]!));
  const added = new Set<string>();
  const queue = theme.flatMap(refs);
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    const p = vars.get(name);
    if (!p || added.has(name)) continue;
    added.add(name);
    queue.push(...refs(p));
  }
  if (added.size === 0) return theme;
  const line = new Map<string, number>();
  for (const d of scanCssTokenDeclarations(css).declarations) if (d.modes.length && !line.has(d.name)) line.set(d.name, d.line);
  const at = (p: TokenPlaces) => line.get(p.name) ?? Number.MAX_SAFE_INTEGER;
  // Array.prototype.sort is stable, so @theme tokens with no known line keep their order.
  return [...theme, ...[...vars.values()].filter((p) => added.has(p.name))].sort((a, b) => at(a) - at(b));
}

/** One parse cache per project root (#961): a token file is re-read only when its mtime or size changed. */
const tokenCaches = new Map<string, FileCache<TokenPlaces[]>>();

function tokenCache(root: string): FileCache<TokenPlaces[]> {
  const key = path.resolve(root);
  let c = tokenCaches.get(key);
  if (!c) tokenCaches.set(key, (c = new FileCache<TokenPlaces[]>()));
  return c;
}

/** Per root: Tailwind v4 stylesheet parses, and whether each other .css file is a Tailwind v4 stylesheet (#961). */
const tailwindCaches = new Map<string, FileCache<TokenPlaces[]>>();
const tailwindDetectCaches = new Map<string, FileCache<boolean>>();

function cacheFor<T>(caches: Map<string, FileCache<T>>, root: string): FileCache<T> {
  const key = path.resolve(root);
  let c = caches.get(key);
  if (!c) caches.set(key, (c = new FileCache<T>()));
  return c;
}
const tailwindCache = (root: string) => cacheFor(tailwindCaches, root);
const tailwindDetectCache = (root: string) => cacheFor(tailwindDetectCaches, root);

/** Token files parsed (cache misses) for `root` since its cache was created; for tests and benchmarks. */
export function tokenFileParses(root: string): number {
  const key = path.resolve(root);
  return (tokenCaches.get(key)?.computed ?? 0) + (tailwindCaches.get(key)?.computed ?? 0);
}

/** Forget cached token parses (one root, or all). */
export function clearTokenCache(root?: string): void {
  if (root === undefined) {
    tokenCaches.clear();
    tailwindCaches.clear();
    tailwindDetectCaches.clear();
    tokenResults.clear();
  } else {
    tokenCaches.delete(path.resolve(root));
    tailwindCaches.delete(path.resolve(root));
    tailwindDetectCaches.delete(path.resolve(root));
    tokenResults.delete(path.resolve(root));
  }
}

const COMPONENT_FILE = /\.(tsx|jsx)$/;
const EXPORT_DECL = /^export\s+(?:default\s+)?(?:function\s+([A-Z][A-Za-z0-9_]*)|(?:const|let)\s+([A-Z][A-Za-z0-9_]*)\s*[=:])/;

/**
 * List the shared components (capitalised exports of `.tsx`/`.jsx` files)
 * under `config.components` (default `src/components`), so the agent reuses
 * them instead of rebuilding markup.
 */
export function discoverComponents(root: string, config: InspaConfig = {}): DesignSystemComponent[] {
  const dirs = config.components ?? ["src/components"];
  const out: DesignSystemComponent[] = [];
  const seen = new Set<string>();
  for (const d of dirs) {
    const abs = resolveInsideRoot(root, d);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) continue;
    for (const f of walk(abs)) {
      if (!COMPONENT_FILE.test(f) || /\.(test|spec|stories)\.[jt]sx$/.test(f)) continue;
      const rel = toPosix(path.relative(root, f));
      readFileSync(f, "utf8")
        .split(/\r?\n/)
        .forEach((text, i) => {
          const m = EXPORT_DECL.exec(text);
          const name = m?.[1] ?? m?.[2];
          if (!name || seen.has(`${rel}#${name}`)) return;
          seen.add(`${rel}#${name}`);
          out.push({ name, file: rel, line: i + 1 });
        });
    }
  }
  return out;
}

const SOURCE_FILE = /\.(tsx|jsx|ts|js)$/;
const COMPONENT_NAME = /^[A-Z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*$/;

/**
 * Count JSX uses of `<component` (e.g. `<Button ` / `<Button>` / `<Button/>`) in
 * source files under `root`, skipping node_modules, dist, tests and stories. A
 * cheap text scan (#118): good enough to tell the designer "affects N uses".
 */
export function countUsages(root: string, component: string): number {
  if (!COMPONENT_NAME.test(component)) throw new Error(`Not a component name: ${JSON.stringify(component)}`);
  const escaped = component.replace(/\./g, "\\.");
  const re = new RegExp(`<${escaped}(?=[\\s/>])`, "g");
  let n = 0;
  for (const f of walk(path.resolve(root))) {
    if (!SOURCE_FILE.test(f) || /\.d\.ts$/.test(f) || /\.(test|spec|stories)\.[jt]sx?$/.test(f)) continue;
    const text = readFileSync(f, "utf8");
    n += text.match(re)?.length ?? 0;
  }
  return n;
}

function numbered(lines: string[], start: number, end: number, mark?: number): string {
  const width = String(end).length;
  const out: string[] = [];
  for (let n = start; n <= end; n++) {
    const prefix = n === mark ? ">" : " ";
    out.push(`${prefix}${String(n).padStart(width)} | ${lines[n - 1] ?? ""}`);
  }
  return out.join("\n");
}

const DECL = /^\s*(?:export\s+)?(?:default\s+)?(?:function\s+([A-Z][A-Za-z0-9_]*)\s*[(<]|(?:const|let)\s+([A-Z][A-Za-z0-9_]*)\s*[=:])/;

/**
 * Line index (0-based) where the declaration starting at `start` ends: the
 * first line where braces and parens are balanced again after the body opened
 * (a `{` outside the parameter list, or an arrow `=>`).
 */
function blockEnd(lines: string[], start: number): number {
  let braces = 0;
  let parens = 0;
  let body = false;
  for (let i = start; i < lines.length; i++) {
    // Ignore brackets inside string/template literals and line comments (roughly).
    const text = lines[i]!.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/.*$/, "");
    if (text.includes("=>")) body = true;
    for (const ch of text) {
      if (ch === "(") parens++;
      else if (ch === ")") parens--;
      else if (ch === "{") {
        if (parens === 0) body = true;
        braces++;
      } else if (ch === "}") braces--;
    }
    if (body && braces <= 0 && parens <= 0) return i;
  }
  return lines.length - 1;
}

/**
 * Find the component declaration enclosing `line` (1-based). Prefers a
 * declaration named `component` when given.
 */
export function findEnclosingComponent(lines: string[], line: number, component?: string): { name: string; startLine: number; endLine: number } | undefined {
  let fallback: { name: string; startLine: number; endLine: number } | undefined;
  for (let i = Math.min(line, lines.length) - 1; i >= 0; i--) {
    const m = DECL.exec(lines[i]!);
    const name = m?.[1] ?? m?.[2];
    if (!name) continue;
    const end = blockEnd(lines, i);
    if (end + 1 < line) continue; // ends before the selected line
    const found = { name, startLine: i + 1, endLine: end + 1 };
    if (!component || name === component) return found;
    fallback ??= found;
  }
  return fallback;
}

/** Build the agent's context for the element stamped at `src`. */
export function buildContext(opts: BuildContextOptions): ElementContext {
  const root = path.resolve(opts.root);
  // The one resolver (#1422): the location is held to the file, and the text read here, once, is
  // the text the agent is shown.
  const loc = resolveSource(root, opts.src);
  const abs = loc.abs;
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    throw new Error(`Source file not found: ${loc.file}`);
  }
  const config = loadConfig(root);
  const n = opts.contextLines ?? config.contextLines ?? DEFAULT_CONTEXT_LINES;
  const lines = loc.code.split(/\r?\n/);
  if (loc.line > lines.length) {
    throw new Error(`Line ${loc.line} is past the end of ${loc.file} (${lines.length} lines)`);
  }
  const file = toPosix(path.relative(root, abs));
  const start = Math.max(1, loc.line - n);
  const end = Math.min(lines.length, loc.line + n);

  const ctx: ElementContext = {
    file,
    line: loc.line,
    surroundingSource: numbered(lines, start, end, loc.line),
    surroundingStartLine: start,
    tokens: discoverTokens(root, config),
    designSystem: { components: discoverComponents(root, config) },
  };
  if (loc.column !== undefined) ctx.column = loc.column;
  if (opts.prompt) {
    const mentions = extractMentions(opts.prompt, ctx.tokens.tokens, ctx.designSystem.components);
    if (mentions) ctx.mentions = mentions;
  }
  if (opts.component) ctx.component = opts.component;
  if (opts.props) ctx.props = opts.props;
  const enclosing = findEnclosingComponent(lines, loc.line, opts.component);
  if (enclosing) {
    ctx.componentSource = {
      ...enclosing,
      source: numbered(lines, enclosing.startLine, enclosing.endLine, loc.line),
    };
  }
  return ctx;
}

/** Render the instruction text handed to the agent. Deterministic (snapshot-tested). */
/**
 * Convert to the agent adapter's `EditContext` (`src/agent/types.ts`):
 * verbatim (un-numbered) surrounding source and a flat token list.
 */
export function toEditContext(context: ElementContext): EditContext {
  const target: EditContext["target"] = { file: context.file, line: context.line };
  if (context.column !== undefined) target.column = context.column;
  if (context.component) target.component = context.component;
  const out: EditContext = {
    target,
    surroundingSource: context.surroundingSource
      .split("\n")
      .map((l) => l.replace(/^[> ]\s*\d+ \| /, ""))
      .join("\n"),
    surroundingStartLine: context.surroundingStartLine,
    tokens: context.tokens.tokens,
  };
  if (context.props) out.props = context.props;
  if (context.mentions) out.mentions = context.mentions;
  return out;
}

export function renderPrompt(context: ElementContext, userPrompt: string): string {
  const where = `${context.file}:${context.line}${context.column ? `:${context.column}` : ""}`;
  const parts: string[] = [];
  parts.push(
    "You are editing a React app in place for a designer, using the project's real code.",
    "",
    "## Designer's request",
    userPrompt.trim(),
    "",
    "## Selected element",
    `- File: ${where}`,
  );
  if (context.component) parts.push(`- Component: <${context.component}>`);
  if (context.props && Object.keys(context.props).length > 0) {
    parts.push(`- Props: ${JSON.stringify(context.props)}`);
  }
  parts.push("", `### Source around ${where} (selected line marked with >)`, "```tsx", context.surroundingSource, "```");
  if (context.componentSource) {
    const c = context.componentSource;
    parts.push("", `### Enclosing component <${c.name}> (${context.file}:${c.startLine}-${c.endLine})`, "```tsx", c.source, "```");
  }
  parts.push(...describeMentions(context.mentions, "##"));
  parts.push("", "## Design tokens");
  if (context.tokens.tokens.length === 0) {
    parts.push("No token files found.");
  } else {
    parts.push(`From ${context.tokens.files.join(", ")}. Use these via var(--name); do not hard-code colors, spacing, radii or fonts.`);
    for (const t of context.tokens.tokens) parts.push(`- ${t.name}: ${t.value}`);
  }
  parts.push("", "## Shared components");
  if (context.designSystem.components.length === 0) {
    parts.push("No shared components found.");
  } else {
    parts.push("Reuse these instead of writing new markup for the same thing:");
    for (const c of context.designSystem.components) parts.push(`- <${c.name}> ${c.file}:${c.line}`);
  }
  parts.push(
    "",
    "## Rules",
    `1. Edit the selected element in place in ${context.file}; keep the change as small as the request allows.`,
    "2. Use the existing design tokens and shared components above. If the request needs a value that no token covers, say so in your summary instead of inventing one.",
    "3. Don't touch unrelated files, and don't add dependencies.",
    "4. Keep the code compiling: the app hot-reloads and the designer sees the result immediately.",
    "5. Finish with a one-paragraph summary of what you changed.",
  );
  return parts.join("\n") + "\n";
}
