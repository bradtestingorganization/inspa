/**
 * Option metrics (#456, master doc › Canvas screens › E15 › RN-13 Option criteria; Build order P0-11): every ×3 option
 * carries numbers to choose by, computed by the check pass on the option's diff, never by the agent.
 *
 * - {@link optionMetrics}: the check pass (`checkStep`, no retry) on what the option changed: its on-system score
 *   (RN-12), its contrast issues, and the accessibility critic's other findings.
 * - {@link BundleMeasurer}: the built size of an app folder in bytes, or undefined when it can't be built. A variant's
 *   `bundleDeltaBytes` is its worktree's size minus the base commit's, and is left out (never 0) when either side
 *   couldn't be measured. {@link viteBundleMeasurer} is the measurer for Vite apps; other apps are not measured yet.
 * - LCP is not measured yet (it needs a browser run per option), so `lcpDeltaMs` is always absent.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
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

/** Vite's CLI as `<dir>/node_modules/vite/bin/vite.js`, looked up from `appDir` to the filesystem root. */
function findViteBin(appDir: string): string | undefined {
  for (let dir = path.resolve(appDir); ; dir = path.dirname(dir)) {
    const bin = path.join(dir, "node_modules", "vite", "bin", "vite.js");
    if (existsSync(bin)) return bin;
    if (path.dirname(dir) === dir) return undefined;
  }
}

async function usesVite(appDir: string): Promise<boolean> {
  try {
    const pkg = JSON.parse(await readFile(path.join(appDir, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
    const deps = { ...pkg["dependencies"], ...pkg["devDependencies"] };
    return "vite" in deps && !("next" in deps);
  } catch {
    return false;
  }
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
    const bin = findViteBin(appDir);
    if (!bin) return undefined;
    const out = await mkdtemp(path.join(tmpdir(), "inspa-bundle-"));
    try {
      const ok = await new Promise<boolean>((resolve) => {
        execFile(
          process.execPath,
          [bin, "build", "--outDir", out, "--emptyOutDir", "--logLevel", "error"],
          { cwd: appDir, timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, FORCE_COLOR: "0" }, ...(signal ? { signal } : {}) },
          (err) => resolve(!err),
        );
      });
      if (!ok) return undefined;
      const bytes = await dirBytes(out);
      return bytes > 0 ? bytes : undefined;
    } catch {
      return undefined;
    } finally {
      await rm(out, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}
