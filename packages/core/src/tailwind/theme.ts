/**
 * Tailwind detection and theme (#732): is the project styled with Tailwind, which major
 * version, and what is on its theme scale (spacing, colours, radius, font sizes, weights,
 * line heights, letter spacing, font families).
 *
 * - **v4**: a CSS file under the project that `@import`s `tailwindcss` (or declares `@theme`).
 *   The scale is Tailwind's own `tailwindcss/theme.css` (resolved from the project's
 *   node_modules) overlaid with the project's `@theme { --… }` blocks.
 * - **v3**: a `tailwind.config.{js,cjs,mjs,ts,cts,mts}` file. The scale is Tailwind's
 *   default theme, then the config's literal `theme` and `theme.extend` values (parsed, never
 *   run: `tailwindConfigTheme`), then `--…` declarations of any `@theme`.
 *
 * `tailwindTokens` turns the scale into the `{ name, value }` design tokens the Inspector's
 * pickers, steppers and keyboard nudge already understand: `--spacing-4: 16px`,
 * `--color-red-500: oklch(…)`, `--radius-md: 6px`, `--text-sm: 14px`, … (the names Tailwind v4
 * gives its theme variables; spacing steps are `--spacing-<step>`).
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { walkProjectFiles } from "../context.js";
import { tailwindConfigTheme } from "./config.js";

export interface TailwindTheme {
  version: 3 | 4;
  /** One spacing step in px (v4 `--spacing`, 0.25rem = 4px by default). */
  spacingPx: number;
  /** Named spacing values from `@theme` (`--spacing-gutter: 20px` → `gutter: 20`), px. */
  spacing: Record<string, number>;
  /** `red-500` → `oklch(…)` / `#ef4444`. */
  colors: Record<string, string>;
  /** `md` → 6 (px). */
  radius: Record<string, number>;
  /** `sm` → 14 (px). */
  fontSize: Record<string, number>;
  /** `bold` → `700`. */
  fontWeight: Record<string, string>;
  /** `tight` → `1.25`. */
  leading: Record<string, string>;
  /** `wide` → `0.025em`. */
  tracking: Record<string, string>;
  /** `sans` → `ui-sans-serif, …`. */
  fonts: Record<string, string>;
  /** `tablet` → 900 (px): the project's own screens, where they were read; Tailwind's when left out. */
  screens?: Record<string, number>;
}

export interface TailwindInfo {
  version: 3 | 4;
  /** Repo-relative file that showed it: the CSS entry (v4) or the config (v3). */
  file: string;
  theme: TailwindTheme;
  /** Where the default scale came from: the installed `tailwindcss/theme.css`, or Inspa's built-in copy. */
  scaleFrom: "installed" | "built-in";
}

/** The spacing steps Tailwind documents (and the Inspector steps through). */
export const SPACING_STEPS: readonly number[] = [
  0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 72, 80, 96,
];

/** Tailwind's defaults for when `tailwindcss/theme.css` isn't installed (v3 values, which v4 kept). */
const BUILT_IN = `
--color-black: #000; --color-white: #fff;
--color-slate-50: #f8fafc; --color-slate-100: #f1f5f9; --color-slate-200: #e2e8f0; --color-slate-300: #cbd5e1; --color-slate-400: #94a3b8;
--color-slate-500: #64748b; --color-slate-600: #475569; --color-slate-700: #334155; --color-slate-800: #1e293b; --color-slate-900: #0f172a;
--color-gray-50: #f9fafb; --color-gray-100: #f3f4f6; --color-gray-200: #e5e7eb; --color-gray-300: #d1d5db; --color-gray-400: #9ca3af;
--color-gray-500: #6b7280; --color-gray-600: #4b5563; --color-gray-700: #374151; --color-gray-800: #1f2937; --color-gray-900: #111827;
--color-red-500: #ef4444; --color-red-600: #dc2626; --color-orange-500: #f97316; --color-amber-500: #f59e0b;
--color-green-500: #22c55e; --color-green-600: #16a34a; --color-blue-500: #3b82f6; --color-blue-600: #2563eb;
--color-indigo-500: #6366f1; --color-indigo-600: #4f46e5; --color-purple-500: #a855f7; --color-pink-500: #ec4899;
--radius-xs: 0.125rem; --radius-sm: 0.25rem; --radius-md: 0.375rem; --radius-lg: 0.5rem; --radius-xl: 0.75rem;
--radius-2xl: 1rem; --radius-3xl: 1.5rem; --radius-4xl: 2rem;
--text-xs: 0.75rem; --text-sm: 0.875rem; --text-base: 1rem; --text-lg: 1.125rem; --text-xl: 1.25rem; --text-2xl: 1.5rem;
--text-3xl: 1.875rem; --text-4xl: 2.25rem; --text-5xl: 3rem; --text-6xl: 3.75rem; --text-7xl: 4.5rem; --text-8xl: 6rem; --text-9xl: 8rem;
--font-weight-thin: 100; --font-weight-extralight: 200; --font-weight-light: 300; --font-weight-normal: 400; --font-weight-medium: 500;
--font-weight-semibold: 600; --font-weight-bold: 700; --font-weight-extrabold: 800; --font-weight-black: 900;
--leading-tight: 1.25; --leading-snug: 1.375; --leading-normal: 1.5; --leading-relaxed: 1.625; --leading-loose: 2;
--tracking-tighter: -0.05em; --tracking-tight: -0.025em; --tracking-normal: 0em; --tracking-wide: 0.025em; --tracking-wider: 0.05em; --tracking-widest: 0.1em;
--font-sans: ui-sans-serif, system-ui, sans-serif; --font-serif: ui-serif, Georgia, serif; --font-mono: ui-monospace, monospace;
--spacing: 0.25rem;
`;

const V3_CONFIG = /^tailwind\.config\.(js|cjs|mjs|ts|cts|mts)$/;
const V4_IMPORT = /@import\s+(?:url\()?["']tailwindcss(?:\/[\w./-]*)?["']/;
const THEME_BLOCK = /@theme\b[^{]*\{/g;

/** `0.375rem` → 6, `6px` → 6, `0` → 0; NaN for anything else. */
export function lengthPx(value: string): number {
  const m = /^\s*(-?\d*\.?\d+)(px|rem|em)?\s*$/i.exec(value);
  if (!m) return NaN;
  const n = Number(m[1]);
  const unit = (m[2] ?? "px").toLowerCase();
  return unit === "px" ? n : n * 16;
}

/** The `--name: value` declarations inside every `@theme { … }` block of `css`. */
export function themeDeclarations(css: string): Array<{ name: string; value: string }> {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Array<{ name: string; value: string }> = [];
  THEME_BLOCK.lastIndex = 0;
  for (let m = THEME_BLOCK.exec(text); m; m = THEME_BLOCK.exec(text)) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < text.length && depth > 0; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") depth--;
    }
    out.push(...declarations(text.slice(start, i - 1)));
  }
  return out;
}

function declarations(body: string): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  const re = /(--[A-Za-z0-9_.-]+)\s*:\s*([^;{}]+);?/g;
  for (let m = re.exec(body); m; m = re.exec(body)) out.push({ name: m[1]!, value: m[2]!.trim().replace(/\s+/g, " ") });
  return out;
}

/** Build a theme from `--…` theme variables (later ones win, `--color-*: initial` clears a namespace). */
export function themeFrom(vars: ReadonlyArray<{ name: string; value: string }>, version: 3 | 4): TailwindTheme {
  const theme: TailwindTheme = {
    version,
    spacingPx: 4,
    spacing: {},
    colors: {},
    radius: {},
    fontSize: {},
    fontWeight: {},
    leading: {},
    tracking: {},
    fonts: {},
  };
  const NS: Array<[string, keyof TailwindTheme]> = [
    ["--color-", "colors"],
    ["--radius-", "radius"],
    ["--text-", "fontSize"],
    ["--font-weight-", "fontWeight"],
    ["--leading-", "leading"],
    ["--tracking-", "tracking"],
    ["--spacing-", "spacing"],
    ["--font-", "fonts"],
  ];
  for (const { name, value } of vars) {
    if (name === "--spacing") {
      const px = lengthPx(value);
      if (px > 0) theme.spacingPx = px;
      continue;
    }
    const ns = NS.find(([p]) => name.startsWith(p));
    if (!ns) continue;
    const key = name.slice(ns[0].length);
    const bucket = theme[ns[1]] as Record<string, string | number>;
    if (key === "*") {
      if (value === "initial") for (const k of Object.keys(bucket)) delete bucket[k];
      continue;
    }
    // `--text-sm--line-height` and friends describe a utility, they aren't a scale step.
    if (!key || key.includes("--")) continue;
    if (ns[1] === "radius" || ns[1] === "fontSize" || ns[1] === "spacing") {
      const px = lengthPx(value);
      if (!Number.isNaN(px)) bucket[key] = px;
    } else bucket[key] = value;
  }
  return theme;
}

/** Tailwind's own theme.css, resolved from the project (hoisted node_modules included). */
function installedThemeCss(root: string): string | null {
  try {
    const req = createRequire(path.join(root, "package.json"));
    const pkg = req.resolve("tailwindcss/package.json");
    const css = path.join(path.dirname(pkg), "theme.css");
    return existsSync(css) ? readFileSync(css, "utf8") : null;
  } catch {
    return null;
  }
}

/**
 * Detect Tailwind under `root`. Null when the project doesn't use it. Reads files only
 * (never runs the config); cheap enough to call per request.
 */
export function detectTailwind(root: string): TailwindInfo | null {
  let files: string[];
  try {
    files = walkProjectFiles(root);
  } catch {
    return null;
  }
  const rel = (f: string) => path.relative(root, f).split(path.sep).join("/");
  const css = files.filter((f) => f.endsWith(".css"));
  const themes: Array<{ name: string; value: string }> = [];
  let entry: string | null = null;
  for (const f of css) {
    let text: string;
    try {
      text = readFileSync(f, "utf8");
    } catch {
      continue;
    }
    if (!entry && V4_IMPORT.test(text)) entry = rel(f);
    if (/@theme\b/.test(text)) themes.push(...themeDeclarations(text));
  }
  const config = files.find((f) => V3_CONFIG.test(path.basename(f)));
  if (!entry && !config) return null;
  const version: 3 | 4 = entry ? 4 : 3;
  const installed = installedThemeCss(root);
  const defaults = installed ? themeDeclarations(installed) : declarations(BUILT_IN);
  // A v3 config's own theme (`extend.colors.brand` → `bg-brand`) sits between the defaults and any `@theme`.
  let configVars: Array<{ name: string; value: string }> = [];
  if (version === 3 && config) {
    try {
      configVars = tailwindConfigTheme(readFileSync(config, "utf8"), config);
    } catch {
      configVars = [];
    }
  }
  // theme.css in v4 sets `--spacing` outside the colour list; BUILT_IN has it too.
  return {
    version,
    file: entry ?? rel(config!),
    theme: themeFrom([...defaults, ...configVars, ...themes], version),
    scaleFrom: installed ? "installed" : "built-in",
  };
}

/** `4` → `4`, `0.5` → `0_5`: a `.` isn't allowed in a custom property name (`--spacing-0_5`). */
export function stepName(n: number): string {
  return String(n).replace(".", "_");
}

/**
 * The theme as design tokens for the Inspector (`GET /api/tokens` adds them with
 * `file: "tailwind"`): every documented spacing step, the named spacing, colours, radius,
 * font sizes, weights, line heights, letter spacing and font families.
 */
export function tailwindTokens(theme: TailwindTheme): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  for (const n of SPACING_STEPS) out.push({ name: `--spacing-${stepName(n)}`, value: `${round(n * theme.spacingPx)}px` });
  for (const [k, px] of Object.entries(theme.spacing)) out.push({ name: `--spacing-${k}`, value: `${round(px)}px` });
  for (const [k, v] of Object.entries(theme.colors)) out.push({ name: `--color-${k}`, value: v });
  for (const [k, px] of Object.entries(theme.radius)) out.push({ name: `--radius-${k}`, value: `${round(px)}px` });
  for (const [k, px] of Object.entries(theme.fontSize)) out.push({ name: `--text-${k}`, value: `${round(px)}px` });
  for (const [k, v] of Object.entries(theme.fontWeight)) out.push({ name: `--font-weight-${k}`, value: v });
  for (const [k, v] of Object.entries(theme.leading)) out.push({ name: `--leading-${k}`, value: v });
  for (const [k, v] of Object.entries(theme.tracking)) out.push({ name: `--tracking-${k}`, value: v });
  for (const [k, v] of Object.entries(theme.fonts)) out.push({ name: `--font-${k}`, value: v });
  const seen = new Set<string>();
  return out.filter((t) => (seen.has(t.name) ? false : (seen.add(t.name), true)));
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}
