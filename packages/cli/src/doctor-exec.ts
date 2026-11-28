/**
 * The commands `inspa doctor` runs (git, gh, the Cursor CLI), bounded (#1444).
 *
 * - One shared deadline for the whole run ({@link DOCTOR_COMMAND_BUDGET_MS} from the start): each
 *   command gets what is left of it, at most {@link COMMAND_TIMEOUT_MS}. Commands run concurrently.
 * - A command that has not answered by then is killed with its whole process group (it is started
 *   detached, as its own group), and its result is {@link TIMED_OUT}: the line it feeds says
 *   "did not answer in N s" as a warning.
 * - git never takes an optional lock (`--no-optional-locks` and `GIT_OPTIONAL_LOCKS=0`): `git status`
 *   would otherwise refresh `.git/index`, and doctor writes nothing.
 * - `prefetch` runs a list at once and keeps the answers; `sync` hands them to core's synchronous
 *   checks (`DoctorDeps.exec`). A command that was not prefetched is not run.
 * - The runner owns every child it starts: a caller that gives up early (`timeoutMs`) has it killed then,
 *   and `reap()` (called by `doctor` on every way out) stops whatever is left and waits until it is gone.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { basename } from "node:path";
import type { DoctorDeps, ExecResult } from "@inspa/core";

/** Every command doctor runs gets at most this long. */
export const COMMAND_TIMEOUT_MS = 1500;
/** All of doctor's commands are done (answered or killed) within this from the start. */
export const DOCTOR_COMMAND_BUDGET_MS = 1800;

/** The result of a command that did not answer in time (and was killed). */
export const TIMED_OUT: ExecResult = Object.freeze({ code: 124, stdout: "", stderr: "timed out" });

/** After SIGTERM, a command's process group gets this long before SIGKILL. */
export const KILL_GRACE_MS = 100;

export interface RunOptions {
  env?: Record<string, string | undefined>;
  /** Give up sooner than the runner's own limit (the caller's own deadline); the command is killed then. */
  timeoutMs?: number;
  /** Drop stdout (a command that prints a token, e.g. `gh auth token`). */
  discardStdout?: boolean;
}

/** Arguments with git's no-lock flag in front, for a git binary. */
export function noLockArgs(cmd: string, args: readonly string[]): string[] {
  return basename(cmd).replace(/\.exe$/i, "") === "git" && args[0] !== "--no-optional-locks" ? ["--no-optional-locks", ...args] : [...args];
}

/** git answers for a folder; gh and the Cursor CLI answer the same anywhere, so their answers are shared. */
const keyOf = (cmd: string, args: readonly string[], cwd: string | undefined) => JSON.stringify([cmd, args, basename(cmd) === "git" ? (cwd ?? "") : ""]);

export interface BoundedRunner {
  /** Run one command; null when it is not installed, {@link TIMED_OUT} when it did not answer in time. */
  run(cmd: string, args: readonly string[], cwd?: string, opts?: RunOptions): Promise<ExecResult | null>;
  /** Run these at once and keep their answers for {@link sync}. */
  prefetch(commands: readonly (readonly [string, readonly string[], string, RunOptions?])[]): Promise<void>;
  /** Core's synchronous `exec`: a prefetched answer, else the command run now within the bounds. */
  sync: DoctorDeps["exec"];
  /** Commands that did not answer in time (their names). */
  timedOut(): string[];
  /** Stop every child still running (process group, SIGTERM then SIGKILL) and wait until each has exited. */
  reap(): Promise<void>;
  /** The timeout in seconds, for "did not answer in N s". */
  seconds: number;
}

export interface RunnerOptions {
  env: Record<string, string | undefined>;
  /** When the run started (default now). */
  start?: number;
  budgetMs?: number;
  timeoutMs?: number;
  now?: () => number;
}

export function boundedRunner(o: RunnerOptions): BoundedRunner {
  const now = o.now ?? Date.now;
  const deadline = (o.start ?? now()) + (o.budgetMs ?? DOCTOR_COMMAND_BUDGET_MS);
  const limit = o.timeoutMs ?? COMMAND_TIMEOUT_MS;
  const left = () => Math.max(0, Math.min(limit, deadline - now()));
  const cache = new Map<string, ExecResult | null>();
  const late = new Set<string>();
  const baseEnv = { ...o.env, GIT_OPTIONAL_LOCKS: "0" } as NodeJS.ProcessEnv;

  /** Every child doctor started that has not exited yet: the one place that owns them (see `reap`). */
  const live = new Map<ChildProcess, Promise<void>>();

  /** SIGTERM to the child's process group, SIGKILL after {@link KILL_GRACE_MS}; resolves when the child has exited. */
  const killGroup = (child: ChildProcess): Promise<void> => {
    const exited = live.get(child) ?? Promise.resolve();
    const signal = (sig: NodeJS.Signals) => {
      try {
        // No pid: it never started (not installed), and there is nothing to signal. Never signal without one:
        // a signal to pid 0 would reach doctor's own process group.
        if (!child.pid) return;
        if (process.platform !== "win32") process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch {
        /* already gone */
      }
    };
    signal("SIGTERM");
    const hard = setTimeout(() => signal("SIGKILL"), KILL_GRACE_MS);
    return exited.then(() => {
      clearTimeout(hard);
      // The child is gone; anything it left in its group goes now too.
      signal("SIGKILL");
    });
  };

  const run: BoundedRunner["run"] = (cmd, rawArgs, cwd, opts = {}) =>
    new Promise((resolve) => {
      const args = noLockArgs(cmd, rawArgs);
      const ms = Math.min(left(), opts.timeoutMs ?? Infinity);
      if (ms <= 0) {
        late.add(basename(cmd));
        return resolve(TIMED_OUT);
      }
      let stdout = "";
      let stderr = "";
      let done = false;
      const finish = (r: ExecResult | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(r);
      };
      let child: ChildProcess;
      try {
        child = spawn(cmd, args, { cwd, env: { ...baseEnv, ...opts.env, GIT_OPTIONAL_LOCKS: "0" } as NodeJS.ProcessEnv, detached: process.platform !== "win32", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      } catch {
        return resolve(null);
      }
      live.set(
        child,
        new Promise<void>((exited) =>
          child
            .once("exit", () => {
              // Whatever the command left running in its group (a background helper) goes with it.
              try {
                if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
              } catch {
                /* nothing left */
              }
              exited();
            })
            .once("error", () => exited()),
        ),
      );
      void live.get(child)!.then(() => live.delete(child));
      // When this caller gives up, the command and everything it started are stopped.
      const timer = setTimeout(() => {
        late.add(basename(cmd));
        child.stdout?.destroy();
        child.stderr?.destroy();
        void killGroup(child);
        finish(TIMED_OUT);
      }, ms);
      child.stdout?.on("data", (d: Buffer) => {
        if (!opts.discardStdout && stdout.length < 256 * 1024) stdout += d.toString("utf8");
      });
      child.stderr?.on("data", (d: Buffer) => {
        if (stderr.length < 64 * 1024) stderr += d.toString("utf8");
      });
      child.on("error", (e: NodeJS.ErrnoException) => finish(e.code === "ENOENT" ? null : { code: 1, stdout, stderr: e.message }));
      child.on("close", (code) => finish({ code: code ?? 1, stdout, stderr }));
    });

  return {
    run,
    async prefetch(commands) {
      await Promise.all(
        commands.map(async ([cmd, args, cwd, opts]) => {
          const key = keyOf(cmd, args, cwd);
          if (!cache.has(key)) cache.set(key, await run(cmd, args, cwd, opts));
        }),
      );
    },
    sync(cmd, args, cwd) {
      const key = keyOf(cmd, args, cwd);
      if (cache.has(key)) return cache.get(key)!;
      if (left() <= 0) {
        late.add(basename(cmd));
        return TIMED_OUT;
      }
      // Not asked up front: doctor does not start a process it could not bound and reap.
      return { code: 1, stdout: "", stderr: "not run" };
    },
    async reap() {
      await Promise.all([...live.keys()].map(killGroup));
    },
    timedOut: () => [...late],
    seconds: limit / 1000,
  };
}

/** A runner over a synchronous `exec` with no bounds of its own (tests inject `DoctorDeps.exec`). */
export function plainRunner(exec: DoctorDeps["exec"]): BoundedRunner {
  return {
    run: async (cmd, args, cwd) => exec(cmd, [...args], cwd ?? process.cwd()),
    prefetch: async () => {},
    sync: exec,
    timedOut: () => [],
    reap: async () => {},
    seconds: COMMAND_TIMEOUT_MS / 1000,
  };
}
