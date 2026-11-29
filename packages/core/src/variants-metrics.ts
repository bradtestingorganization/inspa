/**
 * Option metrics (#456, master doc › Canvas screens › E15 › RN-13 Option criteria; Build order P0-11): every ×3 option
 * carries numbers to choose by, computed by the check pass on the option's diff, never by the agent.
 *
 * - {@link optionMetrics}: the check pass (`checkStep`, no retry) on what the option changed: its on-system score
 *   (RN-12), its contrast issues, and the accessibility critic's other findings.
 * - {@link BundleMeasurer}: the built size of an app folder in bytes, or undefined when it can't be built. A variant's
 *   `bundleDeltaBytes` is its worktree's size minus the base commit's, and is left out (never 0) when either side
 *   couldn't be measured. {@link viteBundleMeasurer} measures Vite apps, {@link nextBundleMeasurer} Next apps, and
 *   {@link appBundleMeasurer} (the daemon's default) picks between them per app; other apps are not measured yet.
 * - LCP is not measured yet (it needs a browser run per option), so `lcpDeltaMs` is always absent.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readdir, readFile, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { OptionMetrics } from "@inspa/protocol";
import { accessibilityCritic } from "./critics/accessibility.js";
import { checkStep, type ScoreComponent } from "./edit/check-pass.js";
import type { Finding, TokenInput } from "./guardrails/offSystem.js";

export interface OptionMetricsInput {
  /** Absolute app root of the option (its worktree's app folder). */
  root: string;
  files: readonly string[];
  /** File → contents at the option's base commit (missing: new). */
  before: Readonly<Record<string, string>>;
  /** File → contents with the option's change. */
  after: Readonly<Record<string, string>>;
  /** The option's off-system findings, after the house rules and `inspa-ignore` exceptions. */
  findings: readonly Finding[];
  tokens?: TokenInput;
  components?: readonly ScoreComponent[];
}

/** The check pass on one option's change: its score, contrast issues and accessibility findings. No bundle size. */
export async function optionMetrics(input: OptionMetricsInput): Promise<OptionMetrics> {
  const result = await checkStep({
    root: input.root,
    attempt: 1,
    files: input.files,
    before: input.before,
    after: input.after,
    findings: input.findings,
    ...(input.tokens ? { tokens: input.tokens } : {}),
    ...(input.components ? { components: input.components } : {}),
    options: { retry: false },
  });
  let a11yFindings = 0;
  try {
    const found = await accessibilityCritic.review({ frames: [], diff: { before: { ...input.before }, after: { ...input.after } } });
    // The critic also reads contrast (checkContrastDiff); those are counted once, in `contrastIssues`.
    a11yFindings = found.filter((f) => f.rule !== "contrast").length;
  } catch {
    // the critic is advice: a throw counts nothing
  }
  return {
    ...(result.score.share !== undefined ? { onSystem: result.score.share } : {}),
    score: result.score,
    a11yFindings,
    contrastIssues: result.findings.filter((f) => f.kind === "contrast").length,
    blocking: result.findings.filter((f) => f.blocking).length + (result.more ?? 0),
  };
}

/** The built size of the app in `appDir`, in bytes; undefined when it can't be built. Never throws. */
export type BundleMeasurer = (appDir: string, signal?: AbortSignal) => Promise<number | undefined>;

/** `with - without`, only when both were measured (an unmeasured size is absent, never 0). */
export function bundleDelta(withOption: number | undefined, without: number | undefined): number | undefined {
  return withOption === undefined || without === undefined ? undefined : withOption - without;
}

/** Bytes of every file under `dir`, source maps left out. */
export async function dirBytes(dir: string): Promise<number> {
  let total = 0;
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirBytes(p);
    else if (e.isFile() && !e.name.endsWith(".map")) total += (await stat(p)).size;
  }
  return total;
}

/** The `node_modules` folder holding `rel` (a path inside it), looked up from `appDir` to the filesystem root. */
function findNodeModules(appDir: string, rel: string): string | undefined {
  for (let dir = path.resolve(appDir); ; dir = path.dirname(dir)) {
    const modules = path.join(dir, "node_modules");
    if (existsSync(path.join(modules, rel))) return modules;
    if (path.dirname(dir) === dir) return undefined;
  }
}

const VITE_BIN = path.join("vite", "bin", "vite.js");
const NEXT_BIN = path.join("next", "dist", "bin", "next");

/** The app's dependencies and devDependencies; empty when there's no readable package.json. */
async function appDeps(appDir: string): Promise<Record<string, string>> {
  try {
    const pkg = JSON.parse(await readFile(path.join(appDir, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
    return { ...pkg["dependencies"], ...pkg["devDependencies"] };
  } catch {
    return {};
  }
}

async function usesVite(appDir: string): Promise<boolean> {
  const deps = await appDeps(appDir);
  return "vite" in deps && !("next" in deps);
}

/** Runs `node <bin> ...args` in `cwd`; true when it exited 0 within `timeout`. */
function runBuild(bin: string, args: readonly string[], cwd: string, timeout: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    execFile(
      process.execPath,
      [bin, ...args],
      {
        cwd,
        timeout,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, FORCE_COLOR: "0", NEXT_TELEMETRY_DISABLED: "1" },
        ...(signal ? { signal } : {}),
      },
      (err) => resolve(!err),
    );
  });
}

export interface ViteBundleMeasurerOptions {
  /** Longest a build may take before the size is left out. Default 90 s. */
  timeoutMs?: number;
}

/**
 * Measures a Vite app: `vite build` into a temporary folder outside the app (so the option's worktree stays clean),
 * then the bytes it wrote. Undefined for an app that isn't Vite, has no Vite installed, or fails to build in time.
 */
export function viteBundleMeasurer(options: ViteBundleMeasurerOptions = {}): BundleMeasurer {
  const timeout = options.timeoutMs ?? 90_000;
  return async (appDir, signal) => {
    if (!(await usesVite(appDir))) return undefined;
    const modules = findNodeModules(appDir, VITE_BIN);
    if (!modules) return undefined;
    const out = await mkdtemp(path.join(tmpdir(), "inspa-bundle-"));
    try {
      const args = ["build", "--outDir", out, "--emptyOutDir", "--logLevel", "error"];
      if (!(await runBuild(path.join(modules, VITE_BIN), args, appDir, timeout, signal))) return undefined;
      const bytes = await dirBytes(out);
      return bytes > 0 ? bytes : undefined;
    } catch {
      return undefined;
    } finally {
      await rm(out, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}

/** Top-level folders never copied into the Next build's temp folder: installs, build output and version control. */
const NEXT_COPY_SKIP = new Set(["node_modules", ".next", ".git", "out", ".turbo", ".vercel"]);

export interface NextBundleMeasurerOptions {
  /** Longest a build may take before the size is left out. Default 90 s. */
  timeoutMs?: number;
}

/**
 * Measures a Next app. `next build` writes `.next`, the folder the option's running `next dev` also uses, so the build
 * never runs in the app: its source is copied to a temporary folder (without node_modules, `.next`, `.git` or build
 * output), the `node_modules` that holds Next is linked in, and `next build` runs there. The size is the bytes of
 * `.next/static`, what a browser downloads (the JS and CSS chunks), source maps left out. Next 16 and later build with
 * `--webpack`: Turbopack refuses a `node_modules` link that points outside the project. Undefined for an app that
 * isn't Next, has no Next installed, or fails to build in time.
 */
export function nextBundleMeasurer(options: NextBundleMeasurerOptions = {}): BundleMeasurer {
  const timeout = options.timeoutMs ?? 90_000;
  return async (appDir, signal) => {
    if (!("next" in (await appDeps(appDir)))) return undefined;
    const modules = findNodeModules(appDir, NEXT_BIN);
    if (!modules) return undefined;
    let major: number;
    try {
      const pkg = JSON.parse(await readFile(path.join(modules, "next", "package.json"), "utf8")) as { version?: string };
      major = Number.parseInt(pkg.version ?? "", 10) || 0;
    } catch {
      return undefined;
    }
    const tmp = await mkdtemp(path.join(tmpdir(), "inspa-bundle-next-"));
    try {
      const src = path.resolve(appDir);
      const app = path.join(tmp, "app");
      await cp(src, app, { recursive: true, filter: (from) => path.dirname(from) !== src || !NEXT_COPY_SKIP.has(path.basename(from)) });
      await symlink(modules, path.join(app, "node_modules"), process.platform === "win32" ? "junction" : "dir");
      const args = ["build", ...(major >= 16 ? ["--webpack"] : [])];
      if (!(await runBuild(path.join(modules, NEXT_BIN), args, app, timeout, signal))) return undefined;
      const statics = path.join(app, ".next", "static");
      if (!existsSync(statics)) return undefined;
      const bytes = await dirBytes(statics);
      return bytes > 0 ? bytes : undefined;
    } catch {
      return undefined;
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}

/** The daemon's measurer: {@link nextBundleMeasurer} for a Next app, {@link viteBundleMeasurer} for a Vite app, else undefined. */
export function appBundleMeasurer(options: { timeoutMs?: number } = {}): BundleMeasurer {
  const next = nextBundleMeasurer(options);
  const vite = viteBundleMeasurer(options);
  return async (appDir, signal) => ("next" in (await appDeps(appDir)) ? next(appDir, signal) : vite(appDir, signal));
}
