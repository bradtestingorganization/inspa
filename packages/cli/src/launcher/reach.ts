/**
 * Reaching the Inspa launcher from a project (the editor's Inspa logo goes to the launcher, the projects home).
 *
 * ## Interface
 * - `launcherInfoPath(env?)`: `<configDir>/launcher.json`, where a running launcher says where it is.
 * - `writeLauncherInfo(file, { url, pid, version })`: `inspa desktop` records itself once it is up. Returns the
 *   function that removes the record again, only while it is still this launcher's (a newer launcher's is kept).
 * - `readLauncherInfo(file)`: the record, or null when there is none or it is not one. Only a loopback `http:` URL
 *   is taken: the file must never send the editor anywhere else.
 * - `createLauncherReach(deps?)`: `{ url(), close() }`. `url()` resolves with a running launcher's address: the one
 *   this process started, else the recorded one when its `GET /api/launcher/health` answers as a launcher, else a new
 *   one started as `inspa desktop --port 0 --no-open --json` (the CLI's own code path, a child of this process).
 *   Calls while one is starting share it. `close()` stops the child it started (the CLI calls it when it stops).
 *
 * The record holds no token: the launcher's page needs none (the browser sends its own Origin), and a mutation from
 * anywhere else still needs the token the launcher never writes down.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { configDir, type Env } from "../config-dir.js";
import { LIFELINE_IMPORT, withoutLifeline } from "./owned.js";

export interface LauncherInfo {
  url: string;
  pid: number;
  version: string;
}

export const launcherInfoPath = (env: Env = process.env) => path.join(configDir(env), "launcher.json");

/** Set for a project Home opened: the Home it goes back to. */
export const HOME_URL_ENV = "INSPA_HOME_URL";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** `raw` as a launcher address (`http://<loopback>:<port>/`), else null. */
export function launcherUrlOf(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 200) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" || !LOOPBACK.has(u.hostname) || !u.port || u.username || u.password) return null;
  return `${u.protocol}//${u.host}/`;
}

export function writeLauncherInfo(file: string, info: LauncherInfo): () => void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(info)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
  return () => {
    if (readLauncherInfo(file)?.pid === info.pid) rmSync(file, { force: true });
  };
}

export function readLauncherInfo(file: string): LauncherInfo | null {
  let v: Partial<LauncherInfo>;
  try {
    v = JSON.parse(readFileSync(file, "utf8")) as Partial<LauncherInfo>;
  } catch {
    return null;
  }
  const url = launcherUrlOf(v?.url);
  if (!url || !Number.isInteger(v.pid) || (v.pid as number) <= 0) return null;
  return { url, pid: v.pid as number, version: typeof v.version === "string" ? v.version : "" };
}

/**
 * Which build this process is: the CLI's own file (real path) and when it was built. A launcher left running from
 * another checkout, version or an older build of this one has another identity, and is never reused.
 */
export function buildIdentity(file: string = fileURLToPath(import.meta.url)): string {
  try {
    const real = realpathSync(file);
    return `${real}@${Math.floor(statSync(real).mtimeMs)}`;
  } catch {
    return file;
  }
}

/** Reuse a launcher whose health answer is an Inspa launcher of this very build; anything else is stale. */
export function isCurrentLauncher(health: { name?: unknown; build?: unknown } | null | undefined, mine: string = buildIdentity()): boolean {
  return health?.name === "inspa-launcher" && health.build === mine;
}

/** Does `url` answer as an Inspa launcher of this build? A stale one is left running, untouched, and not used. */
export async function isLauncher(url: string, timeoutMs = 1500, mine: string = buildIdentity()): Promise<boolean> {
  try {
    const res = await fetch(new URL("api/launcher/health", url), { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return false;
    return isCurrentLauncher((await res.json()) as { name?: unknown; build?: unknown }, mine);
  } catch {
    return false;
  }
}

export interface StartedLauncher {
  url: string;
  /** Resolves when the launcher process has gone (stopped or crashed). */
  exited: Promise<void>;
  stop(): void;
}

/**
 * The CLI's own entry, so the launcher runs the same code (and the same loader, in development) as this process.
 * Never this process's own lifeline (a session the launcher started carries one in its execArgv, and with stdin
 * not a pipe from us it stopped the new launcher at once): the launcher gets its own, on the stdin pipe this process
 * holds, so it stops when this process goes, however that happens.
 */
export function cliCommand(execArgv: readonly string[] = process.execArgv, entry: string | undefined = process.argv[1]): { command: string; args: string[] } {
  if (!entry) throw new Error("cannot tell how this CLI was started, so cannot start the launcher");
  return { command: process.execPath, args: ["--import", LIFELINE_IMPORT, ...withoutLifeline(execArgv), entry] };
}

/**
 * Start `inspa desktop --port 0 --no-open --json` as a child and wait for its one JSON line. `cli` replaces the
 * command that runs this CLI (tests).
 */
export function startLauncherChild({
  timeoutMs = 30_000,
  cli = cliCommand(),
}: {
  timeoutMs?: number;
  cli?: { command: string; args: string[] };
} = {}): Promise<StartedLauncher> {
  const { command, args } = cli;
  const child: ChildProcess = spawn(command, [...args, "desktop", "--port", "0", "--no-open", "--json"], {
    // stdin is the launcher's lifeline (owned.ts): a pipe only this process holds, never written to.
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
    env: process.env,
  });
  child.stdin?.on("error", () => undefined);
  (child.stdin as unknown as { unref?: () => void } | null)?.unref?.();
  const exited = new Promise<void>((ok) => child.once("exit", () => ok()));
  const stop = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  };
  return new Promise<StartedLauncher>((resolve, reject) => {
    let buf = "";
    let done = false;
    const fail = (e: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stop();
      reject(e);
    };
    const timer = setTimeout(() => fail(new Error("the launcher did not start in time")), timeoutMs);
    child.once("error", (e) => fail(e));
    child.once("exit", (code) => fail(new Error(`the launcher stopped as it started (exit ${code ?? "signal"})`)));
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
      // Keep reading after the first line, so the pipe never fills while the launcher runs.
      if (done) return;
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      let url: string | null = null;
      try {
        url = launcherUrlOf((JSON.parse(buf.slice(0, nl)) as { url?: unknown }).url);
      } catch {
        // not the JSON line
      }
      if (!url) return fail(new Error("the launcher did not say where it is"));
      done = true;
      clearTimeout(timer);
      resolve({ url, exited, stop });
    });
  });
}

export interface LauncherReachDeps {
  infoFile?: string;
  isLauncher?: (url: string) => Promise<boolean>;
  start?: () => Promise<StartedLauncher>;
}

export interface LauncherReach {
  url(): Promise<string>;
  close(): void;
}

export function createLauncherReach(deps: LauncherReachDeps = {}): LauncherReach {
  const check = deps.isLauncher ?? isLauncher;
  const start = deps.start ?? (() => startLauncherChild());
  let own: StartedLauncher | null = null;
  let pending: Promise<string> | null = null;
  let closed = false;

  async function find(): Promise<string> {
    if (own) return own.url;
    const home = launcherUrlOf(process.env[HOME_URL_ENV]);
    if (home && (await check(home))) return home;
    const info = readLauncherInfo(deps.infoFile ?? launcherInfoPath());
    if (info && (await check(info.url))) return info.url;
    const started = await start();
    if (closed) {
      started.stop();
      throw new Error("Inspa is stopping");
    }
    own = started;
    void started.exited.then(() => {
      if (own === started) own = null;
    });
    return started.url;
  }

  return {
    url() {
      if (closed) return Promise.reject(new Error("Inspa is stopping"));
      return (pending ??= find().finally(() => {
        pending = null;
      }));
    },
    close() {
      closed = true;
      own?.stop();
      own = null;
    },
  };
}
