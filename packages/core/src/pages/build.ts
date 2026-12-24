/**
 * The static build behind a share-link snapshot (#445, FR-17 "Snapshot"): the project's own production build, made
 * with a relative base so it works from any sub-path (`owner.github.io/repo/s/<id>/app/`).
 *
 * Vite apps, and HTML/CSS projects (Decisions › HTML/CSS projects: "published like any snapshot"), whose files are the
 * site as they are and are copied, not built ({@link copyStaticSite}). Next's static export follows later. The build runs the project's own `vite` with a bare
 * environment (PATH, HOME, temp dirs and NODE_ENV only), so nothing from the designer's shell (tokens, cookies,
 * `INSPA_*`, cloud sessions) reaches it; the project's own `.env*` files are still read by Vite, which is why every
 * built env value is scanned for before publishing (scan.ts). Source maps are never shipped: with `sourcesContent`
 * they would publish the app's source to a public site.
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { BuiltEnvOptions } from "./scan.js";

export class SnapshotBuildError extends Error {}

/** The app's own Vite entry (what `import("vite")` gives the app), resolved from `root`. */
function resolveViteEntry(root: string): string {
  try {
    const req = createRequire(path.join(path.resolve(root), "package.json"));
    const pkgPath = req.resolve("vite/package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { exports?: Record<string, unknown>; module?: string; main?: string };
    const pick = (e: unknown): string | undefined => {
      if (typeof e === "string") return e;
      if (!e || typeof e !== "object") return undefined;
      const o = e as Record<string, unknown>;
      return pick(o.import ?? o.default);
    };
    const entry = pick(pkg.exports?.["."]) ?? pkg.module ?? pkg.main;
    if (!entry) throw new Error("no entry");
    return path.join(path.dirname(pkgPath), entry);
  } catch {
    throw new SnapshotBuildError(`Couldn't find Vite for ${root}. Install the app's dependencies (npm install) and try again.`);
  }
}

/** What the app's vite.config says about env: the prefixes it builds in and the folder it reads `.env*` files from. */
export interface ViteEnvConfig {
  /** `envPrefix`, as a list (Vite's default is `["VITE_"]`). */
  prefixes: string[];
  /** The resolved `envDir`, absolute; `null` when the config turns env files off (`envDir: false`). */
  envDir: string | null;
}

const ENV_CONFIG_MARK = "@@inspa-env-config@@";

/**
 * Resolve the app's own vite.config the way `vite build` does (mode production) and read its `envPrefix` and
 * `envDir`, so the publish scan searches for the values a custom prefix or env folder builds in (#445, FR-17 "No
 * secrets"). Runs the app's Vite in a child process with the same bare env as the build; the result comes back on a
 * marked stdout line, since a config's plugins may print too. Rejects with a {@link SnapshotBuildError} when the
 * config can't be read: a scan that doesn't know what the build inlined can't call a snapshot clean.
 */
export function readViteEnvConfig(root: string, timeoutMs = 30_000): Promise<ViteEnvConfig> {
  const entry = pathToFileURL(resolveViteEntry(root)).href;
  const script = [
    `const v = await import(${JSON.stringify(entry)});`,
    `const c = await v.resolveConfig({ root: process.cwd(), logLevel: "silent", mode: "production" }, "build", "production");`,
    `const prefixes = typeof v.resolveEnvPrefix === "function" ? v.resolveEnvPrefix(c) : [].concat(c.envPrefix ?? "VITE_");`,
    `const envDir = c.envDir === false ? null : (c.envDir ?? null);`,
    `process.stdout.write("\\n${ENV_CONFIG_MARK}" + JSON.stringify({ prefixes, envDir }) + "\\n");`,
    `process.exit(0);`,
  ].join("\n");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      cwd: path.resolve(root),
      env: bareBuildEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => void (out += d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => void (err = (err + d.toString("utf8")).slice(-4000)));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    const fail = (why: string) => reject(new SnapshotBuildError(`Couldn't read the app's vite.config to check which env values it builds in${why}`));
    child.on("error", (e) => {
      clearTimeout(timer);
      fail(`: ${e.message}`);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const line = out.split("\n").find((l) => l.startsWith(ENV_CONFIG_MARK));
      if (code !== 0 || !line) return fail(signal ? " (timed out)." : `:\n${err.trim().split("\n").slice(-12).join("\n")}`);
      try {
        const parsed = JSON.parse(line.slice(ENV_CONFIG_MARK.length)) as { prefixes?: unknown; envDir?: unknown };
        const prefixes = Array.isArray(parsed.prefixes) ? parsed.prefixes.filter((p): p is string => typeof p === "string" && p !== "") : [];
        resolve({ prefixes, envDir: typeof parsed.envDir === "string" ? parsed.envDir : null });
      } catch {
        fail(".");
      }
    });
  });
}

/**
 * The scan options for the app at `root` (scan.ts `readBuiltEnv`): its vite.config's `envPrefix` and `envDir` for a
 * Vite app, nothing more otherwise (the default prefixes and `root`'s env files still apply).
 */
export async function builtEnvOptions(root: string): Promise<BuiltEnvOptions> {
  if (!isViteApp(root)) return {};
  const config = await readViteEnvConfig(root);
  return { prefixes: config.prefixes, envDirs: config.envDir ? [config.envDir] : [] };
}

export interface BuildOptions {
  /** The app's folder (where its `vite.config.*` and `package.json` are). */
  root: string;
  /** An empty folder for the build output. */
  outDir: string;
  /** Default 120 s. */
  timeoutMs?: number;
}

const VITE_CONFIGS = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs", "vite.config.cjs", "vite.config.cts"];

/** True when the app at `root` builds with Vite. */
export function isViteApp(root: string): boolean {
  return VITE_CONFIGS.some((f) => existsSync(path.join(root, f)));
}

/** TanStack Start's packages (the framework adapters and the pre-1.0 umbrella), any of which makes an app a Start app. */
const TANSTACK_START_PACKAGES = ["@tanstack/react-start", "@tanstack/solid-start", "@tanstack/vue-start", "@tanstack/start"];

/**
 * True when the app at `root` is a TanStack Start app: one of {@link TANSTACK_START_PACKAGES} in its dependencies.
 * Such an app has a vite.config, but a plain `vite build` of it writes a server build and no `index.html`, so it
 * would pass for a Vite SPA and fail confusingly; snapshot.ts refuses it up front until it gets a build of its own.
 */
export function isTanStackStartApp(root: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
    return TANSTACK_START_PACKAGES.some((name) => Boolean(pkg.dependencies?.[name] ?? pkg.devDependencies?.[name]));
  } catch {
    return false;
  }
}

const NEXT_CONFIGS = ["next.config.js", "next.config.mjs", "next.config.cjs", "next.config.ts", "next.config.mts"];

/**
 * True for an HTML/CSS project, by the CLI's rule (`isStaticProject`): an `index.html` at `root`, no Vite or Next
 * config and no `dev` script (an app with one has a build of its own, and its raw sources must not be copied to a
 * public site). Its files are the site ({@link copyStaticSite}); its frames are pages (`/pricing.html`).
 */
export function isStaticSite(root: string): boolean {
  if (!existsSync(path.join(root, "index.html")) || isViteApp(root) || NEXT_CONFIGS.some((f) => existsSync(path.join(root, f)))) return false;
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { scripts?: Record<string, unknown> };
    if (typeof pkg.scripts?.dev === "string" && pkg.scripts.dev.trim()) return false;
  } catch {
    /* no package.json, or not one that reads: nothing else builds it */
  }
  return true;
}

/** Never copied, wherever they are: project manifests and configs, not part of the site. */
const STATIC_SITE_SKIP =
  /^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|tsconfig(?:\..*)?\.json|jsconfig\.json|composer(?:\.lock|\.json)|deno\.jsonc?|biome\.jsonc?)$/i;

/** What a static site's snapshot copies: the web files the static server serves, nothing else. */
const STATIC_SITE_EXTENSIONS = new Set([
  ".html",
  ".htm",
  ".css",
  ".js",
  ".mjs",
  ".json",
  ".svg",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".ico",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".mp4",
  ".webm",
  ".txt",
]);

/**
 * Copy an HTML/CSS project's site into `outDir`: every web file under `root` (by extension), never a dotted name
 * (`.env`, `.git`, `.inspa`), `node_modules`, a manifest (`package.json`, `tsconfig.json`…), or the project's own top-level `inspa/` folder (fixtures, context and
 * drafts: what the recorder captured lives there). The scan still reads every copied file before anything is pushed.
 */
export function copyStaticSite(root: string, outDir: string): void {
  const walk = (rel: string) => {
    for (const name of readdirSync(path.join(root, rel)).sort()) {
      if (name.startsWith(".") || name === "node_modules" || (!rel && name === "inspa") || STATIC_SITE_SKIP.test(name)) continue;
      const r = rel ? path.join(rel, name) : name;
      const st = statSync(path.join(root, r));
      if (st.isDirectory()) walk(r);
      else if (st.isFile() && STATIC_SITE_EXTENSIONS.has(path.extname(name).toLowerCase())) {
        mkdirSync(path.join(outDir, rel), { recursive: true });
        copyFileSync(path.join(root, r), path.join(outDir, r));
      }
    }
  };
  mkdirSync(outDir, { recursive: true });
  walk("");
}

/** The Vite CLI the app at `root` depends on, resolved the way Node would from it. */
export function resolveViteBin(root: string): string {
  try {
    const req = createRequire(path.join(path.resolve(root), "package.json"));
    const pkgPath = req.resolve("vite/package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { bin?: string | Record<string, string> };
    const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.vite;
    if (!bin) throw new Error("no bin");
    return path.join(path.dirname(pkgPath), bin);
  } catch {
    throw new SnapshotBuildError(`Couldn't find Vite for ${root}. Install the app's dependencies (npm install) and try again.`);
  }
}

/** Only what a build needs to run; never the designer's tokens, cookies or inspa's own variables. */
export function bareBuildEnv(from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const keep = ["PATH", "Path", "HOME", "USERPROFILE", "TMPDIR", "TEMP", "TMP", "SystemRoot", "SYSTEMROOT", "LANG"];
  const env: Record<string, string> = { NODE_ENV: "production" };
  for (const k of keep) if (from[k] !== undefined) env[k] = from[k]!;
  return env;
}

/** Build the Vite app at `root` into `outDir` with `--base ./`. Rejects with the build's last output lines on failure. */
export function buildViteApp(opts: BuildOptions): Promise<void> {
  const bin = resolveViteBin(opts.root);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, "build", "--base", "./", "--outDir", opts.outDir, "--emptyOutDir", "--logLevel", "warn"], {
      cwd: opts.root,
      env: bareBuildEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    const keep = (d: Buffer) => {
      log = (log + d.toString("utf8")).slice(-4000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => child.kill("SIGKILL"), opts.timeoutMs ?? 120_000);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new SnapshotBuildError(`Couldn't start the build: ${e.message}`));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new SnapshotBuildError(`The app's build failed${signal ? " (timed out)" : ""}:\n${log.trim().split("\n").slice(-12).join("\n")}`));
    });
  });
}

const SOURCE_MAP_COMMENT = /\n?\/[/*][#@] sourceMappingURL=[^\n*]*(?:\*\/)?/g;

export interface SnapshotFile {
  /** POSIX path (`assets/index-abc.js`). */
  path: string;
  data: Buffer | string;
}

/** The files under `dir`, POSIX paths in order, without source maps (and without the comments that point at them). */
export function readBuildDir(dir: string): SnapshotFile[] {
  const out: SnapshotFile[] = [];
  const walk = (rel: string) => {
    for (const name of readdirSync(path.join(dir, rel)).sort()) {
      const r = rel ? `${rel}/${name}` : name;
      const full = path.join(dir, r);
      const st = statSync(full);
      if (st.isDirectory()) walk(r);
      else if (st.isFile() && !name.endsWith(".map")) {
        let data: Buffer | string = readFileSync(full);
        if (/\.(?:m?js|css)$/.test(name)) data = data.toString("utf8").replace(SOURCE_MAP_COMMENT, "");
        out.push({ path: r, data });
      }
    }
  };
  walk("");
  return out;
}
