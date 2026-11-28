/**
 * Process ownership for the desktop app (#1466): nothing the app started may outlive it, whatever dies first.
 *
 * Two pieces, both inert outside the desktop app:
 *
 * - **Records.** The desktop shell gives the launcher `INSPA_PROC_DIR`, a folder of its own for this run, and every
 *   process that inherits it (the launcher, each project session) writes one small JSON file there for every
 *   process group it starts: the dev server, an install, a clone, a project session. `{pid, after, before, what}`:
 *   the group leader's pid and the wall-clock window (ms) in which it was spawned. The shell sweeps the folder when
 *   the launcher dies, when it quits, and at its next start (a previous run that crashed, same boot only). It signals a
 *   process only when that process is proven to be the app's: its environment, read from the kernel, carries this
 *   run's `INSPA_RUN_ID` (128 random bits, inherited by everything started under the app), and a recorded leader also
 *   started inside its window. A process whose environment cannot be read, or that dropped the variable, is left
 *   running and reported. Never by name. So spawns here must keep `process.env` (they all spread it).
 *   The file is removed once the group is gone (looked at again for a bounded time: {@link FORGET_WITHIN_MS}).
 * - **Lifeline.** A project session is started with {@link LIFELINE_IMPORT} (`node --import`) and a stdin pipe the
 *   launcher holds. When the launcher dies for any reason, including SIGKILL, the kernel closes that pipe and the
 *   session sends itself SIGTERM, its normal path that stops its own dev server; if its parent pid changes (the
 *   pipe was somehow inherited) it does the same. It exits by force if that takes longer than 15 s.
 *   Windows, known gap: a launcher killed outright (not under the desktop shell's job, winjob.rs) takes its sessions
 *   with it at once, since Node puts every non-detached child in a kill-on-close job; their stop never runs, and a dev
 *   server a session started (outside that job: it breaks away) is left running. A launcher that stops normally, or
 *   closes a session's pipe, gets the session's full stop.
 *
 * The launcher's own lifeline from the shell is the same idea (apps/desktop/src-tauri/src/watch-parent.mjs).
 *
 * - **Group lifeline** (#1568). The same pipe, for a process group whose code is not ours to preload: a dev server
 *   (`npm run dev` and its children). {@link watchGroup} starts a small watcher (`node -e`, its own group) holding a
 *   stdin pipe from this process. When this process dies for any reason, SIGKILL and a crash included, the pipe
 *   closes and the watcher signals the group: SIGTERM, then SIGKILL after a grace period, then exits. `release()`
 *   (from the server's `stop()`, once the group is gone) tells it to exit without signalling. Not on Windows. This
 *   covers the `inspa` CLI in a terminal, where there is no desktop shell to sweep the records; under the desktop app
 *   both apply, and whichever runs first finds the other's work done.
 */
import { processGroupRunning } from "@inspa/core";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/** The folder for this desktop run's records. Set by the desktop shell only. */
export const PROC_DIR_ENV = "INSPA_PROC_DIR";

export interface GroupRecord {
  /** The group leader's pid, which is also the group id (it was spawned detached). */
  pid: number;
  /** `Date.now()` just before the spawn: the leader cannot have started earlier. */
  after: number;
  /** `Date.now()` just after the spawn returned: nor later. */
  before: number;
  /** What it is, for the log: "dev server", "install", "session", ... */
  what: string;
}

const isWindows = process.platform === "win32";

/**
 * How long after the leader exits its record waits for the rest of the group (#1758): a server often exits after the
 * `npm` that leads its group, and on Linux exited members linger as zombies until PID 1 reaps them. A group still
 * running after this stays recorded, for the sweep.
 */
export const FORGET_WITHIN_MS = 30_000;

/**
 * Record `child`, spawned detached between `after` and now, in this run's folder; the record goes away once the
 * child has exited and nothing of its group runs any more (`processGroupRunning` from core: zombies, and processes
 * whose every thread has exited, do not count). It looks 50 ms after the exit, then again, backing off to 1 s, for
 * up to `forgetWithinMs` ({@link FORGET_WITHIN_MS}); a group that outlives that stays recorded, for the sweep. The
 * timers never keep this process alive.
 * Returns the record's path, or undefined when there is no folder (not under the desktop app) or on Windows.
 * Never throws: a record that can't be written must not stop the dev server.
 */
export function recordGroup(
  child: ChildProcess,
  after: number,
  what: string,
  env: NodeJS.ProcessEnv = process.env,
  opts: { forgetWithinMs?: number } = {},
): string | undefined {
  const dir = env[PROC_DIR_ENV];
  const pid = child.pid;
  if (!dir || isWindows || pid === undefined) return undefined;
  const record: GroupRecord = { pid, after, before: Date.now(), what };
  const file = path.join(dir, `${pid}.json`);
  try {
    mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(record) + "\n");
    renameSync(tmp, file);
  } catch {
    return undefined;
  }
  const within = opts.forgetWithinMs ?? FORGET_WITHIN_MS;
  child.once("exit", () => {
    const end = Date.now() + within;
    const look = (delay: number) =>
      setTimeout(() => {
        if (!processGroupRunning(pid)) {
          try {
            rmSync(file, { force: true });
          } catch {
            /* the sweep removes it */
          }
        } else if (Date.now() < end) look(Math.min(delay * 2, 1000));
      }, delay).unref();
    look(50);
  });
  return file;
}

/**
 * The session side of the lifeline, run in the child before its own code (`node --import <this>`).
 *
 * - Main thread only. `--import` also runs in every worker thread the session starts (the proxy's parser pools),
 *   where `process.stdin` is the worker's own stream, ended at once, and `process.pid` is still the session's: a
 *   lifeline there stopped the whole session about a second after it opened any project the proxy serves.
 * - Windows has no signals: `process.kill(self, "SIGTERM")` ends the process at once, skipping the session's stop
 *   (its dev server was left running). There the SIGTERM handlers are run instead.
 * - On Windows `process.ppid` is looked up on every read and is -1 when that fails: only a real, different parent
 *   counts, and only when seen twice in a row (as in the shell's watch-parent.mjs).
 */
export const LIFELINE_SOURCE = `import { isMainThread } from "node:worker_threads";
if (isMainThread) {
  const parent = process.ppid;
  let stopping = false;
  let poll;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    clearInterval(poll);
    setTimeout(() => process.exit(1), 15000).unref();
    if (process.platform !== "win32") process.kill(process.pid, "SIGTERM");
    else if (process.listenerCount("SIGTERM") > 0) process.emit("SIGTERM", "SIGTERM");
    else process.exit(1);
  };
  process.stdin.on("end", stop);
  process.stdin.on("error", stop);
  process.stdin.resume();
  if (typeof process.stdin.unref === "function") process.stdin.unref();
  let changed = 0;
  poll = setInterval(() => {
    const now = process.ppid;
    changed = now > 0 && now !== parent ? changed + 1 : 0;
    if (changed >= 2) stop();
  }, 1000);
  poll.unref();
}
`;

/** `execArgv` without the lifeline: a process a session starts (`inspa desktop` from the logo) must not inherit it. */
export function withoutLifeline(execArgv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < execArgv.length; i++) {
    const arg = execArgv[i]!;
    if (arg === "--import" && execArgv[i + 1] === LIFELINE_IMPORT) i++;
    else if (arg !== `--import=${LIFELINE_IMPORT}`) out.push(arg);
  }
  return out;
}

/** {@link LIFELINE_SOURCE} as a `data:` URL for `node --import`, so no file has to be found at run time. */
export const LIFELINE_IMPORT = `data:text/javascript,${encodeURIComponent(LIFELINE_SOURCE)}`;

/**
 * The watcher of {@link watchGroup}: `node -e <this> <pgid> <graceMs>`. Exits without signalling when told
 * "release" on stdin; otherwise, when stdin closes or its parent changes, stops the group and exits.
 */
export const GROUP_LIFELINE_SOURCE = `const pgid = Number(process.argv[1]);
const grace = Number(process.argv[2]) || 3000;
const parent = process.ppid;
const alive = () => {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
let done = false;
const stop = () => {
  if (done) return;
  done = true;
  clearInterval(poll);
  if (!alive()) process.exit(0);
  try { process.kill(-pgid, "SIGTERM"); } catch {}
  const end = Date.now() + grace;
  setInterval(() => {
    if (!alive()) process.exit(0);
    if (Date.now() > end) {
      try { process.kill(-pgid, "SIGKILL"); } catch {}
      process.exit(0);
    }
  }, 50);
};
let said = "";
process.stdin.on("data", (b) => {
  said += b;
  if (said.includes("release")) {
    done = true;
    process.exit(0);
  }
});
process.stdin.on("end", stop);
process.stdin.on("error", stop);
const poll = setInterval(() => {
  if (process.ppid !== parent) stop();
}, 1000);
`;

export interface GroupLifeline {
  /** The watcher's pid (for tests and logs); undefined when none was started. */
  pid: number | undefined;
  /** The group is stopped by its owner: the watcher exits without signalling it. Safe to call twice. */
  release(): void;
}

/**
 * Stop process group `pgid` (a detached child's pid) when this process dies, however it dies (#1568). See the
 * header. Never throws, and never keeps this process alive. A no-op on Windows (no process groups there).
 */
export function watchGroup(pgid: number, opts: { graceMs?: number; platform?: NodeJS.Platform } = {}): GroupLifeline {
  if ((opts.platform ?? process.platform) === "win32") return { pid: undefined, release: () => {} };
  let watcher: ChildProcess;
  try {
    watcher = spawn(process.execPath, ["-e", GROUP_LIFELINE_SOURCE, String(pgid), String(opts.graceMs ?? 3000)], {
      // Its own group: a signal meant for the server's group, or for this one, must not end the watcher with it.
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
      windowsHide: true,
    });
  } catch {
    return { pid: undefined, release: () => {} };
  }
  watcher.on("error", () => {});
  watcher.stdin?.on("error", () => {});
  watcher.unref();
  (watcher.stdin as unknown as { unref?: () => void } | null)?.unref?.();
  let released = false;
  return {
    pid: watcher.pid,
    release() {
      if (released) return;
      released = true;
      try {
        watcher.stdin?.end("release\n");
      } catch {
        /* gone already */
      }
    },
  };
}
