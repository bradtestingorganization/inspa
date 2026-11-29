/**
 * The static build behind a share-link snapshot (#445, FR-17 "Snapshot"): the project's own production build, made
 * with a relative base so it works from any sub-path (`owner.github.io/repo/s/<id>/app/`).
 *
 * Vite today (Next's static export follows in a later part). The build runs the project's own `vite` with a bare
 * environment (PATH, HOME, temp dirs and NODE_ENV only), so nothing from the designer's shell (tokens, cookies,
 * `INSPA_*`, cloud sessions) reaches it; the project's own `.env*` files are still read by Vite, which is why every
 * built env value is scanned for before publishing (scan.ts). Source maps are never shipped: with `sourcesContent`
 * they would publish the app's source to a public site.
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { PagesFile } from "./git-publish.js";

export class SnapshotBuildError extends Error {}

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

/** The files under `dir`, POSIX paths in order, without source maps (and without the comments that point at them). */
export function readBuildDir(dir: string): PagesFile[] {
  const out: PagesFile[] = [];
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
