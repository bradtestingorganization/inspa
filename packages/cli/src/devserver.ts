import { type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { npmDevServer, type DevServerStarter } from "@inspa/core";
import { detectProject, nodeDetectFs } from "./detect/index.js";
import { appEnv } from "./app-env.js";

const VITE_CONFIGS = ["ts", "mts", "cts", "js", "mjs", "cjs"].map((ext) => `vite.config.${ext}`);

/** Return the path of the Vite config in `cwd`, or undefined. */
export function findViteConfig(cwd: string): string | undefined {
  for (const name of VITE_CONFIGS) {
    const p = join(cwd, name);
    if (existsSync(p)) return p;
  }
  return undefined;
}

const NEXT_CONFIGS = ["js", "mjs", "ts", "cjs"].map((ext) => `next.config.${ext}`);

/** Return the path of the Next.js config in `cwd`, or undefined. */
export function findNextConfig(cwd: string): string | undefined {
  for (const name of NEXT_CONFIGS) {
    const p = join(cwd, name);
    if (existsSync(p)) return p;
  }
  return undefined;
}

export type Framework = "vite" | "next";

/**
 * Which dev server the app in `cwd` uses, Vite (a vite.config wins) or Next.js, or neither: a thin view of
 * `detectProject` (./detect, #1388) for the callers that only start Vite or Next servers.
 */
export function detectFramework(cwd: string): Framework | null {
  if (findViteConfig(cwd)) return "vite";
  return detectProject(cwd, nodeDetectFs).framework === "next" ? "next" : null;
}

/** Whether arguments added to the `dev` script reach `next`: not when the script runs other programs beside it. */
function devScriptIsNext(cwd: string): boolean {
  const script = nodeDetectFs.readFile(join(cwd, "package.json"));
  try {
    const dev = (JSON.parse(script ?? "{}") as { scripts?: { dev?: string } }).scripts?.dev ?? "";
    return /\bnext\b/.test(dev.split(/&&|;|\|/).pop()!) && !/--parallel|concurrently|run-p|npm-run-all/.test(dev);
  } catch {
    return true;
  }
}

/**
 * Per-worktree starter for a Next.js app (#1083): `npm run dev -- --port <p>`, i.e. `next dev --port <p>`, or `PORT=<p>`
 * alone when the script would hand the flag to another program too. Vite's `--strictPort` is left out because `next dev`
 * rejects unknown flags. Each option worktree is its own directory, so each server gets its own `.next` build dir.
 */
export function nextDevServer(timeoutMs = 120_000): DevServerStarter {
  return async (opts) => {
    const { env } = await appEnv(opts.cwd, { port: opts.port });
    return npmDevServer({
      args: devScriptIsNext(opts.cwd) ? ["--port", "{port}"] : [],
      env: () => ({ ...env, PORT: String(opts.port) }),
      timeoutMs,
    })(opts);
  };
}

export interface FrameworkStarters {
  vite?: DevServerStarter;
  next?: DevServerStarter;
}

/**
 * Default starter for options, compare-with-main and base previews: detects the framework in each
 * worktree it starts (#1083) and runs `next dev` for a Next app, otherwise the Vite-flavoured npm starter.
 */
export function frameworkDevServer(starters: FrameworkStarters = {}): DevServerStarter {
  const vite =
    starters.vite ??
    (async (opts: Parameters<DevServerStarter>[0]) => {
      const { env } = await appEnv(opts.cwd, { port: opts.port });
      return npmDevServer({ env: () => env })(opts);
    });
  const next = starters.next ?? nextDevServer();
  return (opts) => (detectFramework(opts.cwd) === "next" ? next(opts) : vite(opts));
}

export interface DevServer {
  url: string;
  child: ChildProcess;
  /** Kill the dev server and its whole process tree. Safe to call twice. */
  stop: () => Promise<void>;
}
