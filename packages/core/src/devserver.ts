/**
 * Per-worktree dev servers for variants. Each variant gets its own dev server
 * on a free port. The default starter runs `npm run dev -- --port <p> --strictPort`
 * (Vite's flags) and waits until the port answers HTTP.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { request } from "node:http";
import { createServer } from "node:net";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface StartDevServerOptions {
  /** Directory to run the dev server in (the variant's app root). */
  cwd: string;
  /** Port to listen on. */
  port: number;
  /** Receives the dev server's output. */
  onOutput?: (text: string) => void;
}

export interface RunningDevServer {
  url: string;
  /** Stop the dev server and its process tree. Safe to call more than once. */
  stop: () => Promise<void>;
}

/** Starts a dev server; injectable so tests never spawn real ones. */
export type DevServerStarter = (opts: StartDevServerOptions) => Promise<RunningDevServer>;

/** Ask the OS for a free TCP port on 127.0.0.1. */
export function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error("Could not get a free port"))));
    });
  });
}

/** Resolve once `url` answers any HTTP response, or reject after `timeoutMs`. */
export async function waitForHttp(url: string, timeoutMs: number, isDead?: () => string | undefined): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const dead = isDead?.();
    if (dead) throw new Error(dead);
    const ok = await new Promise<boolean>((resolve) => {
      const req = request(url, { method: "GET" }, (res) => {
        res.resume();
        done(true);
      });
      // The first page can take a while to compile, and a request given up on starts that over: this one is held until it
      // is answered, the server is gone or the time is up.
      const watch = setInterval(() => (isDead?.() || Date.now() > deadline) && req.destroy(), 200);
      const done = (answered: boolean) => {
        clearInterval(watch);
        resolve(answered);
      };
      req.on("error", () => done(false));
      req.on("close", () => done(false));
      req.end();
    });
    if (ok) return;
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs / 1000}s waiting for ${url}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

const isWindows = process.platform === "win32";

function killTree(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM"): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (isWindows) {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      // The child leads its own process group (detached), so this reaches npm, sh and vite.
      process.kill(-child.pid, signal);
    }
  } catch {
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  }
}

export interface NpmDevServerOptions {
  /** npm script to run. Default `dev`. */
  script?: string;
  /** Extra args after `--`; `{port}` is replaced. Default Vite's `--port {port} --strictPort`. */
  args?: string[];
  /** Default 60s. */
  timeoutMs?: number;
  /** Extra environment for the server in `cwd`. */
  env?: (cwd: string) => Record<string, string>;
}

/**
 * Whether anything of process group `pgid` is still running. `kill(-pgid, 0)` alone says yes as long as the group
 * has any member at all, and on Linux that includes zombies: members that have exited but whose parent has not
 * collected them yet. When `npm` exits first its grandchildren (`sh`, the server) are handed to PID 1, and where
 * PID 1 is slow to reap them (a container's own init: measured ~1-1.5 s) they sit there as zombies (#1696). A zombie
 * runs nothing and holds no port, so a group whose only members are zombies counts as gone; Linux only, where
 * `/proc` shows each process's state and group (and each thread's: see {@link anyThreadRunning}). A group of someone
 * else's (EPERM) counts as running.
 */
export function processGroupRunning(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
  if (process.platform !== "linux") return true;
  let entries: string[];
  try {
    entries = readdirSync("/proc");
  } catch {
    return true;
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let stat: string;
    try {
      stat = readFileSync(`/proc/${entry}/stat`, "utf8");
    } catch {
      continue; // gone meanwhile, or not ours to read
    }
    const { state, pgrp } = parseStat(stat);
    if (pgrp !== pgid) continue;
    if (!exited(state) || anyThreadRunning(entry)) return true;
  }
  return false;
}

/** `pid (comm) state ppid pgrp ...`; comm may hold spaces and parentheses, so split after the last ")". */
function parseStat(stat: string): { state: string; pgrp: number } {
  const [state = "", , pgrp] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return { state, pgrp: Number(pgrp) };
}

const exited = (state: string) => state === "Z" || state === "X";

/**
 * A process's own stat shows its main thread: Z once that thread has exited (`pthread_exit`) even while another
 * thread still runs. So a Z member is gone only when every thread under `/proc/<pid>/task` is Z or X; anything this
 * cannot read counts as running (fail safe: the record stays, and is looked at again).
 */
function anyThreadRunning(pid: string): boolean {
  try {
    for (const tid of readdirSync(`/proc/${pid}/task`)) {
      if (!exited(parseStat(readFileSync(`/proc/${pid}/task/${tid}/stat`, "utf8")).state)) return true;
    }
    return false;
  } catch {
    return true;
  }
}

/** How long after the leader exits a record waits for the rest of its group; a group that outlives this stays recorded, for the app's sweep. */
const FORGET_WITHIN_MS = 30_000;

/**
 * Under the desktop app (`INSPA_PROC_DIR`, #1466), record a dev server's process group so the app can stop it
 * even if this process is killed first: the same `{pid, after, before, what}` file as the CLI's
 * `launcher/owned.ts` (which documents the format and the shell's checks). Removed once the group is gone: the
 * leader (`npm`) often exits before its server does, so it looks again, backing off, for up to
 * {@link FORGET_WITHIN_MS}. The timers never keep this process alive.
 */
function recordDevServer(child: ChildProcess, after: number): void {
  const dir = process.env.INSPA_PROC_DIR;
  const pid = child.pid;
  if (!dir || isWindows || pid === undefined) return;
  const file = join(dir, `${pid}.json`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify({ pid, after, before: Date.now(), what: "dev server" }) + "\n");
    renameSync(`${file}.tmp`, file);
  } catch {
    return;
  }
  child.once("exit", () => {
    const end = Date.now() + FORGET_WITHIN_MS;
    const look = (delay: number) =>
      setTimeout(() => {
        if (!processGroupRunning(pid)) {
          try {
            rmSync(file, { force: true });
          } catch {
            /* the app's sweep removes it */
          }
        } else if (Date.now() < end) look(Math.min(delay * 2, 1000));
      }, delay).unref();
    look(50);
  });
}

/** Build a starter that runs `npm run <script> -- <args>` and waits for the port. */
export function npmDevServer(options: NpmDevServerOptions = {}): DevServerStarter {
  const script = options.script ?? "dev";
  const argTemplate = options.args ?? ["--port", "{port}", "--strictPort"];
  const timeoutMs = options.timeoutMs ?? 60_000;
  return async ({ cwd, port, onOutput }) => {
    const args = argTemplate.map((a) => a.replace("{port}", String(port)));
    const after = Date.now();
    const child = spawn(isWindows ? "npm.cmd" : "npm", ["run", script, "--", ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      detached: !isWindows,
      shell: isWindows,
      windowsHide: true,
      env: { ...process.env, ...options.env?.(cwd), FORCE_COLOR: "0", BROWSER: "none" },
    });
    recordDevServer(child, after);
    let output = "";
    const onData = (buf: Buffer) => {
      const text = buf.toString();
      output = (output + text).slice(-4000);
      onOutput?.(text);
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    let spawnError: Error | undefined;
    child.once("error", (e) => (spawnError = e));

    // Last resort: never orphan a dev server when this process exits.
    const onParentExit = () => killTree(child);
    process.once("exit", onParentExit);
    child.once("exit", () => process.off("exit", onParentExit));

    let stopped: Promise<void> | undefined;
    const stop = (): Promise<void> => {
      stopped ??= new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null || spawnError) return resolve();
        const force = setTimeout(() => killTree(child, "SIGKILL"), 3000);
        child.once("exit", () => {
          clearTimeout(force);
          resolve();
        });
        killTree(child);
      });
      return stopped;
    };

    const url = `http://localhost:${port}/`;
    try {
      await waitForHttp(url, timeoutMs, () => {
        if (spawnError) return `Could not start \`npm run ${script}\` in ${cwd}: ${spawnError.message}`;
        if (child.exitCode !== null) {
          return `\`npm run ${script}\` in ${cwd} exited (code ${child.exitCode}) before serving ${url}\n${output.trim()}`;
        }
        return undefined;
      });
    } catch (e) {
      await stop();
      throw e;
    }
    return { url, stop };
  };
}
