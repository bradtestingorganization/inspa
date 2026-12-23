import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { npmDevServer, type DevServerStarter } from "@inspa/core";
import { detectProject, nodeDetectFs } from "./detect/index.js";
import { kitEnv } from "./kit-dir.js";
import { nextEnv } from "./next-root.js";
import { recordGroup } from "./launcher/owned.js";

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
export function nextDevServer(timeoutMs?: number): DevServerStarter {
  return (opts) =>
    npmDevServer({
      args: devScriptIsNext(opts.cwd) ? ["--port", "{port}"] : [],
      env: (cwd) => ({ ...nextEnv(cwd), PORT: String(opts.port) }),
      ...(timeoutMs ? { timeoutMs } : {}),
    })(opts);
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
  const vite = starters.vite ?? npmDevServer();
  const next = starters.next ?? nextDevServer();
  return (opts) => (detectFramework(opts.cwd) === "next" ? next(opts) : vite(opts));
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/**
 * Extract the app URL from the dev server's ready banner, if present: Vite's and Next 13+'s
 * "Local: http://..." line, or older Next's "ready - started server on ..., url: http://...".
 */
export function parseLocalUrl(output: string): string | undefined {
  const text = output.replace(ANSI, "");
  const m = text.match(/Local:\s+(https?:\/\/\S+)/) ?? text.match(/started server on \S+,? url: (https?:\/\/\S+)/);
  return m?.[1];
}

export interface DevServer {
  url: string;
  child: ChildProcess;
  /** Kill the dev server and its whole process tree. Safe to call twice. */
  stop: () => Promise<void>;
}

export interface SpawnOptions {
  cwd: string;
  /** npm script to run (default "dev"). */
  script?: string;
  timeoutMs?: number;
  /** Receives the dev server's output as it arrives. */
  onOutput?: (text: string) => void;
}

const isWindows = process.platform === "win32";

function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (isWindows) {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      // The child leads its own process group (detached), so this reaches npm, sh and vite.
      process.kill(-child.pid, "SIGTERM");
    }
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      /* already gone */
    }
  }
}

/** Spawn `npm run <script>` in `cwd` and resolve once Vite prints its Local: URL. */
export function spawnDevServer(opts: SpawnOptions): Promise<DevServer> {
  const script = opts.script ?? "dev";
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const after = Date.now();
  const child = spawn(isWindows ? "npm.cmd" : "npm", ["run", script], {
    cwd: opts.cwd,
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWindows,
    shell: isWindows,
    windowsHide: true,
    // INSPA_KIT_DIR (#713): where inspa's wireframe kit is, for drafts that import it (./kit-dir.ts).
    env: { ...process.env, ...kitEnv(), ...nextEnv(opts.cwd), FORCE_COLOR: "0" },
  });
  recordGroup(child, after, "dev server");

  // Last resort: if this process exits without stop(), don't orphan the dev server.
  const onParentExit = () => killTree(child);
  process.once("exit", onParentExit);
  child.once("exit", () => process.off("exit", onParentExit));

  let stopped: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    stopped ??= new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      const force = setTimeout(() => {
        if (!isWindows && child.pid !== undefined) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            /* gone */
          }
        }
      }, 3000);
      child.once("exit", () => {
        clearTimeout(force);
        resolve();
      });
      killTree(child);
    });
    return stopped;
  };

  return new Promise<DevServer>((resolve, reject) => {
    let output = "";
    let done = false;
    const finish = (err?: Error, url?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) {
        void stop().then(() => reject(err));
      } else {
        resolve({ url: url!, child, stop });
      }
    };
    const onData = (buf: Buffer) => {
      const text = buf.toString();
      opts.onOutput?.(text);
      if (done) return;
      output += text;
      const url = parseLocalUrl(output);
      if (url) finish(undefined, url);
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", onData);
    child.once("error", (e) => finish(new Error(`Could not start \`npm run ${script}\`: ${e.message}`)));
    child.once("exit", (code) => finish(new Error(`\`npm run ${script}\` exited (code ${code}) before printing a "Local:" URL.\n${output.trim()}`)));
    const timer = setTimeout(
      () => finish(new Error(`Timed out after ${timeoutMs / 1000}s waiting for \`npm run ${script}\` to print a "Local:" URL.`)),
      timeoutMs,
    );
  });
}
