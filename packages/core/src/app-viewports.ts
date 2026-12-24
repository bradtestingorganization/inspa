/**
 * The app's viewports (#441, master doc › E04 Frames › FR-5 Size chip, FR-6 Theme chip): the breakpoints the
 * user's app declares and whether it has a dark mode, project-wide. The size chip lists the breakpoints, then
 * the presets; the theme chip is shown only when `darkMode.has` is true.
 *
 * Breakpoints come from, in this order of trust (one per width, the most trusted source kept):
 *  1. `tailwind-config`: Tailwind v3's `tailwind.config.{js,cjs,mjs,ts,cts,mts}`, `theme.screens` (replaces
 *     Tailwind's defaults) and `theme.extend.screens` (adds to them), read statically with the TypeScript
 *     parser. The config is code and is never run: a value it computes is not read.
 *  2. `tailwind-theme`: Tailwind v4. A stylesheet that `@import`s `tailwindcss` gets Tailwind's default
 *     screens, overridden by name by `--breakpoint-*` in `@theme`; `--breakpoint-*: initial` clears them.
 *  3. `css-token`: `--breakpoint-*` / `--bp-*` / `--screen-*` custom properties outside `@theme`.
 *  4. `css-media`: plain `@media (min-width | max-width: …)` queries (`parseCssBreakpoints`).
 *
 * Dark mode comes from Tailwind's `darkMode` setting (v3) or `@custom-variant dark` (v4), then a dark theme
 * selector in the CSS (`.dark`, `[data-theme="dark"]`, … as `token-themes` reads them), then
 * `@media (prefers-color-scheme: dark)`. A Tailwind app that leaves `darkMode` at its default and only writes
 * `dark:` utilities is not seen yet (no stylesheet says so).
 *
 * Stylesheets are the project's (`projectCssFiles`), without the `inspa/` design workspace: drafts are not the app.
 * Pure reads; the daemon caches the answer on the project's source fingerprint (`GET /api/app/viewports`).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { parseCssBreakpoints, projectCssFiles } from "./breakpoints.js";
import { walkProjectFiles } from "./context.js";
import { themeDeclarations } from "./tailwind/theme.js";
import { stripTailwindTheme } from "./tailwind-tokens.js";
import { selectorTheme } from "./token-themes.js";

/** Where a breakpoint was read from. */
export type AppBreakpointSource = "tailwind-config" | "tailwind-theme" | "css-media" | "css-token";

/** One breakpoint of the app. */
export interface AppBreakpoint {
  /** The screen's name (`md`, `tablet`), when the source names it. A plain media query has none. */
  name?: string;
  /** In CSS px (`em`/`rem` × 16), rounded. */
  width: number;
  source: AppBreakpointSource;
  /** Root-relative file it was read from (posix separators). Tailwind's defaults name the file that brought Tailwind in. */
  file: string;
}

/** Whether the app has a dark mode, and how it is switched on. `has: false` means no theme chip. */
export interface AppDarkMode {
  has: boolean;
  /** `class` (`.dark` on an ancestor), `attribute` (`[data-theme="dark"]`) or `media` (`prefers-color-scheme`). */
  mechanism?: "class" | "attribute" | "media";
  /** What turns it on: `.dark`, `[data-theme="dark"]`, `(prefers-color-scheme: dark)`. */
  selector?: string;
  /** Root-relative file that said so. */
  file?: string;
}

/** A size the size chip offers after the app's breakpoints. */
export interface AppViewportPreset {
  name: string;
  width: number;
}

/** FR-5: Phone 390, Tablet 834, Desktop 1440. */
export const APP_VIEWPORT_PRESETS: readonly AppViewportPreset[] = [
  { name: "Phone", width: 390 },
  { name: "Tablet", width: 834 },
  { name: "Desktop", width: 1440 },
];

/** Everything the size and theme chips need, as `GET /api/app/viewports` answers it. */
export interface AppViewports {
  breakpoints: AppBreakpoint[];
  presets: AppViewportPreset[];
  darkMode: AppDarkMode;
}

/** Tailwind's default screens (v3's `theme.screens`; v4's `--breakpoint-*` are the same widths in rem). */
export const TAILWIND_DEFAULT_SCREENS: Readonly<Record<string, number>> = { sm: 640, md: 768, lg: 1024, xl: 1280, "2xl": 1536 };

const CONFIG_FILE = /^tailwind\.config\.(js|cjs|mjs|ts|cts|mts)$/;
/** `@import "tailwindcss"` (or its theme layer), which brings Tailwind v4's default screens. */
const IMPORTS_TAILWIND_THEME = /@import\s+(?:url\(\s*)?["']tailwindcss(?:\/theme(?:\.css)?)?["']/;
const BREAKPOINT_TOKEN = /--(?:breakpoint|bp|screen)(?:-([\w-]*))?\s*:\s*(\d+(?:\.\d+)?)(px|em|rem)\s*[;}]/gi;
const PRIORITY: Record<AppBreakpointSource, number> = { "tailwind-config": 0, "tailwind-theme": 1, "css-token": 2, "css-media": 3 };
const MEDIA_DARK = "(prefers-color-scheme: dark)";

const posix = (p: string) => p.split(path.sep).join("/");
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** `640px` → 640, `40rem` / `40em` → 640; undefined for anything else (`calc(…)`, a bare number). */
function lengthPx(value: string): number | undefined {
  const m = /^\s*(\d+(?:\.\d+)?)(px|em|rem)\s*$/i.exec(value);
  if (!m) return undefined;
  const n = Number(m[1]);
  return Math.round(m[2]!.toLowerCase() === "px" ? n : n * 16);
}

/** The app's stylesheets with their text: the project's `.css` files outside `inspa/`, unreadable ones skipped. */
function appStylesheets(root: string): Array<{ file: string; css: string }> {
  const out: Array<{ file: string; css: string }> = [];
  for (const file of projectCssFiles(root)) {
    if (file === "inspa" || file.startsWith("inspa/")) continue;
    try {
      out.push({ file, css: readFileSync(path.join(root, file), "utf8") });
    } catch {
      /* listed a moment ago; gone now */
    }
  }
  return out;
}

/** The project's Tailwind v3 config (root-relative): the one at the root, else the first one under it. */
export function findTailwindConfig(root: string): string | undefined {
  let files: string[];
  try {
    files = walkProjectFiles(root);
  } catch {
    return undefined;
  }
  const configs = files.map((f) => posix(path.relative(root, f))).filter((f) => CONFIG_FILE.test(path.posix.basename(f)));
  return configs.find((f) => !f.includes("/")) ?? configs.sort()[0];
}

// ---- Tailwind v3 config, read statically -------------------------------------------------------------------

/** A config's top-level `const`/`let`/`var` initializers by name, for following `export default config`. */
function topLevelValues(sf: ts.SourceFile): Map<string, ts.Expression> {
  const out = new Map<string, ts.Expression>();
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.initializer) out.set(d.name.text, d.initializer);
    }
  }
  return out;
}

/** The object literal an expression stands for: through parens, `as`, `satisfies`, `defineConfig({…})` and a top-level const. */
function objectOf(expr: ts.Expression | undefined, values: Map<string, ts.Expression>, depth = 0): ts.ObjectLiteralExpression | undefined {
  if (!expr || depth > 8) return undefined;
  if (ts.isObjectLiteralExpression(expr)) return expr;
  if (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isNonNullExpression(expr) ||
    ts.isTypeAssertionExpression(expr)
  ) {
    return objectOf(expr.expression, values, depth + 1);
  }
  if (ts.isCallExpression(expr)) {
    for (const arg of expr.arguments) {
      const o = objectOf(arg, values, depth + 1);
      if (o) return o;
    }
    return undefined;
  }
  if (ts.isIdentifier(expr)) return objectOf(values.get(expr.text), values, depth + 1);
  return undefined;
}

/** The config object: `module.exports = …`, `exports.default = …` or `export default …`. */
function configObject(sf: ts.SourceFile, values: Map<string, ts.Expression>): ts.ObjectLiteralExpression | undefined {
  for (const st of sf.statements) {
    if (ts.isExportAssignment(st)) return objectOf(st.expression, values);
    if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const target = st.expression.left.getText(sf).replace(/\s+/g, "");
      if (target === "module.exports" || target === "exports.default" || target === "module.exports.default") {
        return objectOf(st.expression.right, values);
      }
    }
  }
  return undefined;
}

function propName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  return undefined;
}

/** The value of `obj.name`: undefined when it isn't there, `null` when it is there but isn't a plain property. */
function prop(obj: ts.ObjectLiteralExpression, name: string, values: Map<string, ts.Expression>): ts.Expression | null | undefined {
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && propName(p.name) === name) return p.initializer;
    if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return values.get(name) ?? null;
    if ((ts.isMethodDeclaration(p) || ts.isGetAccessorDeclaration(p)) && p.name && propName(p.name) === name) return null;
  }
  return undefined;
}

function stringOf(expr: ts.Expression | undefined): string | undefined {
  if (expr && (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr))) return expr.text;
  return undefined;
}

/** One screen's width: `'640px'`, `{ min: '640px' }`, `{ max: '767px' }`, `[{ min: … }]`. A `raw` screen has none. */
function screenWidth(expr: ts.Expression, values: Map<string, ts.Expression>): number | undefined {
  const s = stringOf(expr);
  if (s !== undefined) return lengthPx(s);
  if (ts.isArrayLiteralExpression(expr)) {
    for (const el of expr.elements) {
      const w = screenWidth(el, values);
      if (w !== undefined) return w;
    }
    return undefined;
  }
  const o = objectOf(expr, values);
  if (!o) return undefined;
  const min = stringOf(prop(o, "min", values) ?? undefined);
  const max = stringOf(prop(o, "max", values) ?? undefined);
  return min !== undefined ? lengthPx(min) : max !== undefined ? lengthPx(max) : undefined;
}

/**
 * A `screens` object's entries in order. `...defaultTheme.screens` puts Tailwind's defaults in its place.
 * Null when `screens` is there but is not a literal object (a function, an import): it can't be read without running the config.
 */
function readScreens(expr: ts.Expression | null, values: Map<string, ts.Expression>, sf: ts.SourceFile): Array<[string, number]> | null {
  const o = expr ? objectOf(expr, values) : undefined;
  if (!o) return null;
  const out: Array<[string, number]> = [];
  for (const p of o.properties) {
    if (ts.isSpreadAssignment(p)) {
      if (/\bscreens$/.test(p.expression.getText(sf))) out.push(...Object.entries(TAILWIND_DEFAULT_SCREENS));
      continue;
    }
    if (!ts.isPropertyAssignment(p)) continue;
    const name = propName(p.name);
    const width = screenWidth(p.initializer, values);
    if (name !== undefined && width !== undefined) out.push([name, width]);
  }
  return out;
}

/** `text` without its `:not(…)` groups (balanced parens): what they name is what turns dark mode off. */
function withoutNot(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; ) {
    if (text.slice(i, i + 5).toLowerCase() === ":not(") {
      let depth = 0;
      let j = i + 4;
      for (; j < text.length; j++) {
        if (text[j] === "(") depth++;
        else if (text[j] === ")" && --depth === 0) break;
      }
      i = j + 1;
      continue;
    }
    out += text[i++];
  }
  return out;
}

/**
 * What a dark-mode selector turns on: `.dark` → class, `[data-mode="dark"]` → attribute, else `@media` → media.
 * A class or attribute wins over a media query (the frame can set it). Qualifiers inside `:not(…)` are what turns
 * dark mode off (`&:not(.light *)`), so they are never reported; with nothing else to go on, there is a dark mode
 * and no selector.
 */
function darkFromSelector(text: string, file: string): AppDarkMode {
  const positive = withoutNot(text.replace(/@media[^{]*/gi, ""));
  const attr = /\[[^\]]+\]/.exec(positive);
  const cls = /\.[A-Za-z_][\w-]*/.exec(positive);
  if (attr && (!cls || attr.index < cls.index)) return { has: true, mechanism: "attribute", selector: attr[0], file };
  if (cls) return { has: true, mechanism: "class", selector: cls[0], file };
  if (/@media|prefers-color-scheme/i.test(text)) return { has: true, mechanism: "media", selector: MEDIA_DARK, file };
  return { has: true, file };
}

interface TailwindConfigFacts {
  /** The config's screens, or null when they can't be read statically. */
  screens: Array<[string, number]> | null;
  darkMode?: AppDarkMode;
}

/** Read a Tailwind v3 config's screens and `darkMode` without running it. */
export function readTailwindConfig(text: string, file: string): TailwindConfigFacts {
  const sf = ts.createSourceFile(file || "tailwind.config.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const values = topLevelValues(sf);
  const config = configObject(sf, values);
  if (!config) return { screens: null };
  const out: TailwindConfigFacts = { screens: null };

  const dark = prop(config, "darkMode", values);
  const mode = dark ? stringOf(dark) : undefined;
  if (mode === "class" || mode === "selector") out.darkMode = { has: true, mechanism: "class", selector: ".dark", file };
  else if (mode === "media") out.darkMode = { has: true, mechanism: "media", selector: MEDIA_DARK, file };
  else if (dark && ts.isArrayLiteralExpression(dark)) {
    const [kind, ...rest] = dark.elements.map((e) =>
      ts.isArrayLiteralExpression(e) ? e.elements.map((x) => stringOf(x) ?? "").join(", ") : (stringOf(e) ?? ""),
    );
    const sel = rest.join(", ").trim();
    if (kind === "class" || kind === "selector") out.darkMode = sel ? darkFromSelector(sel, file) : { has: true, mechanism: "class", selector: ".dark", file };
    else if (kind === "variant" && sel) out.darkMode = darkFromSelector(sel, file);
  }

  const themeExpr = prop(config, "theme", values);
  if (themeExpr === undefined) return { ...out, screens: Object.entries(TAILWIND_DEFAULT_SCREENS) };
  const theme = themeExpr ? objectOf(themeExpr, values) : undefined;
  if (!theme) return out;
  const own = prop(theme, "screens", values);
  let screens: Map<string, number> | null;
  if (own === undefined) screens = new Map(Object.entries(TAILWIND_DEFAULT_SCREENS));
  else {
    const read = readScreens(own, values, sf);
    screens = read ? new Map(read) : null;
  }
  const extendExpr = prop(theme, "extend", values);
  const extend = extendExpr ? objectOf(extendExpr, values) : undefined;
  const more = extend ? prop(extend, "screens", values) : undefined;
  if (screens && more !== undefined) {
    const read = readScreens(more, values, sf);
    if (read) for (const [name, width] of read) screens.set(name, width);
  }
  return { ...out, screens: screens ? [...screens] : null };
}

// ---- Breakpoints ---------------------------------------------------------------------------------------------

/** Every breakpoint the app declares, one per width (the most trusted source kept), sorted by width. */
export function appBreakpoints(root: string): AppBreakpoint[] {
  const found: AppBreakpoint[] = [];

  const config = findTailwindConfig(root);
  if (config) {
    let text: string | undefined;
    try {
      text = readFileSync(path.join(root, config), "utf8");
    } catch {
      text = undefined;
    }
    const screens = text === undefined ? null : readTailwindConfig(text, config).screens;
    for (const [name, width] of screens ?? []) found.push({ name, width, source: "tailwind-config", file: config });
  }

  const sheets = appStylesheets(root);
  // Tailwind v4: the defaults from the stylesheet that imports Tailwind, then `@theme` by name, in file order.
  const v4 = new Map<string, { width: number; file: string }>();
  const entry = sheets.find((s) => IMPORTS_TAILWIND_THEME.test(stripComments(s.css)));
  if (entry) for (const [name, width] of Object.entries(TAILWIND_DEFAULT_SCREENS)) v4.set(name, { width, file: entry.file });
  for (const { file, css } of sheets) {
    const text = stripComments(css);
    if (!/@theme\b/.test(text)) continue;
    if (/--breakpoint-\*\s*:\s*initial\b/.test(text)) v4.clear();
    for (const d of themeDeclarations(text)) {
      const m = /^--breakpoint-([\w-]+)$/.exec(d.name);
      if (!m) continue;
      if (d.value.trim() === "initial") {
        v4.delete(m[1]!);
        continue;
      }
      const width = lengthPx(d.value);
      if (width !== undefined) v4.set(m[1]!, { width, file });
    }
  }
  for (const [name, b] of v4) found.push({ name, width: b.width, source: "tailwind-theme", file: b.file });

  // Plain CSS, with the `@theme` blocks taken out (they were read above).
  for (const { file, css } of sheets) {
    const rest = stripTailwindTheme(css);
    for (const m of rest.matchAll(BREAKPOINT_TOKEN)) {
      const width = lengthPx(`${m[2]}${m[3]}`)!;
      const name = m[1] || undefined;
      found.push({ ...(name ? { name } : {}), width, source: "css-token", file });
    }
    for (const b of parseCssBreakpoints(rest, file)) {
      if (b.query !== "token") found.push({ width: b.width, source: "css-media", file });
    }
  }

  const byWidth = new Map<number, AppBreakpoint>();
  for (const b of found) {
    const had = byWidth.get(b.width);
    if (!had || PRIORITY[b.source] < PRIORITY[had.source]) byWidth.set(b.width, b);
  }
  return [...byWidth.values()].sort((a, b) => a.width - b.width);
}

// ---- Dark mode -----------------------------------------------------------------------------------------------

const QUALIFIER = /\[[^\]]*\]|\.[A-Za-z0-9_-]+/g;

/** The dark-theme qualifier a selector starts from (`.dark .card` → `.dark`, `html[data-theme=dark]` → `[data-theme=dark]`). */
function darkQualifier(selector: string): string | undefined {
  const first = /^\s*([^\s>+~]+)/.exec(selector)?.[1];
  if (!first || selectorTheme(first) !== "dark") return undefined;
  for (const [q] of first.matchAll(QUALIFIER)) if (selectorTheme(q) === "dark") return q;
  return undefined;
}

/** A stylesheet's dark mode: `@custom-variant dark (…)`, then a dark theme selector, then `prefers-color-scheme: dark`. */
export function cssDarkMode(css: string, file = ""): AppDarkMode {
  const text = stripComments(css);
  const variant = /@custom-variant\s+dark\s*(\([^;{]*\)|\{[^}]*\})/.exec(text);
  if (variant) return darkFromSelector(variant[1]!, file);
  for (const m of text.matchAll(/([^{};]+)\{/g)) {
    const prelude = m[1]!.trim();
    if (prelude.startsWith("@")) continue;
    for (const sel of prelude.split(",")) {
      const q = darkQualifier(sel);
      if (q) return { has: true, mechanism: q.startsWith("[") ? "attribute" : "class", selector: q, file };
    }
  }
  if (/@media[^{;]*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/i.test(text)) return { has: true, mechanism: "media", selector: MEDIA_DARK, file };
  return { has: false };
}

/** Whether the app has a dark mode: Tailwind's setting first, then a dark class or attribute in its CSS, then `prefers-color-scheme`. */
export function appDarkMode(root: string): AppDarkMode {
  const config = findTailwindConfig(root);
  if (config) {
    try {
      const dark = readTailwindConfig(readFileSync(path.join(root, config), "utf8"), config).darkMode;
      if (dark) return dark;
    } catch {
      /* unreadable config: the CSS still says */
    }
  }
  let media: AppDarkMode | undefined;
  for (const { file, css } of appStylesheets(root)) {
    const found = cssDarkMode(css, file);
    if (!found.has) continue;
    if (found.mechanism !== "media") return found;
    media ??= found;
  }
  return media ?? { has: false };
}

/** FR-5 and FR-6 in one answer: the app's breakpoints, the presets and its dark mode. */
export function appViewports(root: string): AppViewports {
  return { breakpoints: appBreakpoints(root), presets: APP_VIEWPORT_PRESETS.map((p) => ({ ...p })), darkMode: appDarkMode(root) };
}
