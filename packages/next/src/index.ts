/**
 * @inspa/next — Next.js integration for Inspa.
 *
 *   // next.config.mjs
 *   import withInspa from "@inspa/next";
 *   export default withInspa({ reactStrictMode: true });
 *
 * In development only, registers a pre-loader for project `.jsx`/`.tsx` files (and `.js`/`.mjs` files that
 * contain JSX, as in `create-next-app --js` and most Pages Router apps) that stamps every JSX
 * element with `data-inspa-src="app/page.tsx:5:7"` (the same transform as `@inspa/vite-plugin`),
 * for both webpack (`next dev`) and Turbopack (`next dev --turbopack`, the default since Next 15/16).
 * Production builds are left untouched, except in preview mode, which is opt-in only: `INSPA_PREVIEW=1` or
 * `preview: true` stamps the production build too and lets `@inspa/next/client` load the overlay. Hosts' preview
 * builds (Vercel, Netlify, Render) no longer turn it on: Inspa does not host whole apps (https://inspa.app/docs/no-project-hosting.html).
 *
 * The overlay itself is loaded by `<InspaScript />` / `loadInspaOverlay()` from `@inspa/next/client`.
 *
 * `next` is a peer dependency, but nothing here imports it: the config shapes below are structural.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { previewDecision, previewLogLine, type PreviewDecision } from "@inspa/vite-plugin/preview-env";
import type { InspaLoaderOptions } from "./loader.js";

export type { InspaLoaderOptions } from "./loader.js";
export { shouldStamp, mayContainJsx, relativeSourcePath } from "./loader.js";

/** Absolute path of the loader module (`dist/loader.js` once built). */
export const LOADER_PATH: string = fileURLToPath(new URL("./loader.js", import.meta.url));

/** Next's development-server phase (`PHASE_DEVELOPMENT_SERVER` in `next/constants`). */
export const PHASE_DEVELOPMENT_SERVER = "phase-development-server";
/**
 * Inlined into client code by Next (`env` below): "1" in a preview-mode build, "0" in any other production
 * build. `@inspa/next/client` reads it, and because it is always defined the overlay import is dead code
 * (and its chunk absent) in a production build that is not a preview.
 */
export const PREVIEW_BUILD_ENV = "INSPA_PREVIEW_BUILD";

export interface WithInspaOptions extends InspaLoaderOptions {
  /**
   * Force stamping on or off. By default it is on when `NODE_ENV !== "production"` (object configs) or
   * when Next's phase is the dev server (function configs); webpack's own `dev` flag must agree too.
   */
  dev?: boolean;
  /**
   * Preview mode for production builds: stamp them and load the overlay. Opt-in only: `true` turns it on,
   * `false` off; when unset, env `INSPA_PREVIEW=1` / `0` decides, else off.
   */
  preview?: boolean;
  /**
   * The installed Next version (`"14.2.35"`). Default: read from the `next` package that resolves from
   * this module or from the project. It only decides which config key carries the Turbopack rules.
   */
  nextVersion?: string;
}

// Structural slices of Next's config types (no `next` import, so `next` needn't be installed to build).
interface WebpackRule {
  test?: RegExp;
  enforce?: "pre" | "post";
  exclude?: RegExp;
  use?: { loader: string; options?: object }[];
}
interface WebpackConfig {
  module?: { rules?: unknown[] };
  [key: string]: unknown;
}
interface WebpackContext {
  dev: boolean;
  [key: string]: unknown;
}
type WebpackFn = (config: WebpackConfig, context: WebpackContext) => WebpackConfig;
type TurboLoader = string | { loader: string; options?: object };
type TurboRule = TurboLoader[] | { loaders: TurboLoader[]; as?: string; [key: string]: unknown };
type TurboRules = Record<string, TurboRule | TurboRule[] | unknown>;
interface TurboConfig {
  rules?: TurboRules;
  [key: string]: unknown;
}

export interface NextConfig {
  env?: Record<string, string | undefined>;
  generateBuildId?: (() => string | null | Promise<string | null>) | null;
  webpack?: WebpackFn | null;
  turbopack?: TurboConfig;
  experimental?: { turbo?: TurboConfig; [key: string]: unknown };
  [key: string]: unknown;
}
export type NextConfigFn = (phase: string, ctx: { defaultConfig: NextConfig; [key: string]: unknown }) => NextConfig | Promise<NextConfig>;

export const JSX_TEST = /\.(jsx|tsx|js|mjs)$/;
const NODE_MODULES = /[\\/]node_modules[\\/]/;
const GLOBS = ["*.tsx", "*.jsx", "*.js", "*.mjs"] as const;
function loaderOptions(options: WithInspaOptions): InspaLoaderOptions {
  const out: InspaLoaderOptions = {};
  if (options.stampComposites !== undefined) out.stampComposites = options.stampComposites;
  if (options.root !== undefined) out.root = options.root;
  return out;
}

/** The webpack rule `withInspa` adds (exported for tests and custom setups). */
export function webpackRule(options: InspaLoaderOptions = {}): WebpackRule {
  return { test: JSX_TEST, enforce: "pre", exclude: NODE_MODULES, use: [{ loader: LOADER_PATH, options }] };
}

function isLoaderList(rule: unknown): rule is TurboLoader[] {
  return Array.isArray(rule) && rule.every((l) => typeof l === "string" || (typeof l === "object" && l !== null && "loader" in l));
}

/**
 * Globs whose new rule gets `as: glob` when `keepType` is set. Never `*.js`/`*.mjs`: renaming a `.js`
 * file "as `*.js`" makes Turbopack resolve `file.js.js`, which breaks Next's own App Router client
 * modules ("Can't resolve './layout-router.js.js'").
 */
const AS_GLOBS: ReadonlySet<string> = new Set(["*.tsx", "*.jsx"]);

/**
 * Merge our loader into Turbopack `rules`, keeping every existing rule. If the user already has a rule
 * for `*.tsx`/`*.jsx`/`*.js`/`*.mjs`, ours is appended to its loader list (loaders run last-to-first, so ours still sees
 * the original source first); otherwise a new rule `{ loaders: [ours] }` is added (for `*.js`/`*.mjs` the
 * loader passes files without JSX through untouched).
 *
 * `keepType` adds `as: glob` to the new `*.tsx`/`*.jsx` rules. Turbopack before Next 15.3 needs it:
 * without it a loader's output is parsed as plain JavaScript ("Could not parse module pages/_app.tsx",
 * Next 14.2). Turbopack from 15.3 must not have it: it then looks for `file.tsx.tsx`
 * ("Can't resolve './ProjectBoard.tsx.tsx'", Next 15.5 and 16.0) and keeps the file's type by itself.
 */
export function mergeTurboRules(rules: TurboRules | undefined, options: InspaLoaderOptions = {}, keepType = false): TurboRules {
  const ours: TurboLoader = { loader: LOADER_PATH, options };
  const out: TurboRules = { ...(rules ?? {}) };
  for (const glob of GLOBS) {
    const existing = out[glob];
    if (existing === undefined) {
      out[glob] = keepType && AS_GLOBS.has(glob) ? { loaders: [ours], as: glob } : { loaders: [ours] };
    } else if (isLoaderList(existing)) {
      out[glob] = [...existing, ours];
    } else if (typeof existing === "object" && existing !== null && !Array.isArray(existing) && isLoaderList((existing as { loaders?: unknown }).loaders)) {
      const rule = existing as { loaders: TurboLoader[] };
      out[glob] = { ...rule, loaders: [...rule.loaders, ours] };
    }
    // Anything else (conditional rule arrays, unknown shapes): leave the user's rule alone rather than guess.
  }
  return out;
}

/** The version of the `next` package the app runs, or `undefined` when it cannot be found. */
export function installedNextVersion(root: string = process.cwd()): string | undefined {
  // Next to this package first (a peer dependency sits beside us in the app's node_modules), then the project.
  for (const from of [import.meta.url, path.join(path.resolve(root), "package.json")]) {
    try {
      const file = createRequire(from).resolve("next/package.json");
      const version = (JSON.parse(readFileSync(file, "utf8")) as { version?: unknown }).version;
      if (typeof version === "string") return version;
    } catch {
      // Not resolvable from here; try the next place.
    }
  }
  return undefined;
}

/**
 * Does this Next read the top-level `turbopack` config key? It arrived in 15.3; older versions read
 * `experimental.turbo` and report `turbopack` as an unrecognized key on every start. There is no way
 * to ask Next which keys it accepts, and each side rejects or deprecates the other's key, so this is
 * the one place that looks at the version. An unknown version counts as current.
 */
export function readsTurbopackKey(version: string | undefined): boolean {
  const match = version ? /^(\d+)\.(\d+)\./.exec(version) : null;
  if (!match) return true;
  const major = Number(match[1]);
  return major > 15 || (major === 15 && Number(match[2]) >= 3);
}

/** Set once the preview-mode line is printed; the build's worker processes inherit it. */
const PREVIEW_LOGGED_ENV = "INSPA_PREVIEW_LOGGED";

/**
 * Print the preview-mode line once per `next build`, and nowhere else.
 *
 * The config is loaded far more often than a build happens: by `next start` and by a custom server on every start
 * (with `INSPA_PREVIEW` still set, for example), and by each of the build's worker
 * processes. A config object, the usual `withInspa(nextConfig)`, is not told Next's phase, so the load itself
 * cannot tell which of those it is. `generateBuildId` can: only `next build` calls it (first in its main process,
 * before any worker starts; a Turbopack build calls it once more in its worker when it serialises the config),
 * never `next dev` or `next start`. The line is printed from there, the first time; the app's own
 * `generateBuildId` (or Next's default, `null`) still decides the id.
 */
function logPreviewOnBuild(config: NextConfig, decision: PreviewDecision): NextConfig {
  const userBuildId = config.generateBuildId;
  return {
    ...config,
    async generateBuildId() {
      if (!process.env[PREVIEW_LOGGED_ENV]) {
        process.env[PREVIEW_LOGGED_ENV] = "1";
        console.log(previewLogLine(decision));
      }
      return typeof userBuildId === "function" ? await userBuildId() : null;
    },
  };
}

function applyInspa(config: NextConfig, dev: boolean, options: WithInspaOptions): NextConfig {
  if (!dev) {
    const decision = previewDecision(process.env, options.preview);
    if (!decision.on) return { ...config, env: { ...config.env, [PREVIEW_BUILD_ENV]: "0" } };
    return logPreviewOnBuild(stamp(config, options, true), decision);
  }
  return stamp(config, options, false);
}

function stamp(config: NextConfig, options: WithInspaOptions, preview: boolean): NextConfig {
  const opts = loaderOptions(options);
  const userWebpack = config.webpack;
  const next: NextConfig = {
    ...config,
    webpack(webpackConfig: WebpackConfig, context: WebpackContext) {
      const result = typeof userWebpack === "function" ? userWebpack(webpackConfig, context) : webpackConfig;
      if (context.dev || preview) {
        result.module ??= {};
        result.module.rules ??= [];
        result.module.rules.push(webpackRule(opts));
      }
      return result;
    },
    // Dev: inlined into client code as `process.env.INSPA_ROOT`; `@inspa/next/client` publishes it as
    // `window.__INSPA__.root` for the overlay, like the Vite plugin does in dev. Never in a preview build,
    // which anyone with its URL can read: there it only carries the preview flag.
    env: preview
      ? { ...config.env, [PREVIEW_BUILD_ENV]: "1" }
      : { ...config.env, INSPA_ROOT: path.resolve(options.root ?? process.cwd()).replace(/\\/g, "/") },
  };
  const modern = readsTurbopackKey(options.nextVersion ?? installedNextVersion(options.root));
  // Next >= 15.3 reads `turbopack`. Older versions call it an unrecognized key, so there it is only
  // merged when the user's config already has it.
  if (modern || config.turbopack) {
    next.turbopack = { ...(config.turbopack ?? {}), rules: mergeTurboRules(config.turbopack?.rules, opts, !modern) };
  }
  // Next 14 – 15.2 read `experimental.turbo`, and list it under "Experiments" on every start, so it is
  // written there only under Turbopack (`next dev --turbo` sets TURBOPACK before it loads the config).
  // Newer versions deprecate the key. Either way it is merged when the user's config already has it.
  if (config.experimental?.turbo || (!modern && Boolean(process.env.TURBOPACK))) {
    next.experimental = {
      ...config.experimental,
      turbo: { ...(config.experimental?.turbo ?? {}), rules: mergeTurboRules(config.experimental?.turbo?.rules, opts, !modern) },
    };
  }
  return next;
}

/**
 * Wrap a Next config so dev builds stamp JSX with source locations. Accepts a config object or a
 * `(phase, ctx) => config` function and returns the same kind.
 */
export function withInspa(config?: NextConfig, options?: WithInspaOptions): NextConfig;
export function withInspa(config: NextConfigFn, options?: WithInspaOptions): NextConfigFn;
export function withInspa(config: NextConfig | NextConfigFn = {}, options: WithInspaOptions = {}): NextConfig | NextConfigFn {
  if (typeof config === "function") {
    return async (phase, ctx) => {
      const resolved = await config(phase, ctx);
      return applyInspa(resolved, options.dev ?? phase === PHASE_DEVELOPMENT_SERVER, options);
    };
  }
  return applyInspa(config, options.dev ?? process.env.NODE_ENV !== "production", options);
}

export default withInspa;
