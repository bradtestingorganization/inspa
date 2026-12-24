/**
 * Start this project's dev server with the detected script and package manager (#1427).
 * The contract is in the header of ./index.ts.
 */
import { spawn as nodeSpawn, spawnSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import type { DetectedProject, PackageManager } from "../detect/index.js";
import { dataEnv, sampleEnv } from "../data-env.js";
import { kitEnv } from "../kit-dir.js";
import { nextEnv } from "../next-root.js";
import { tsJsxEnv } from "../ts-jsx-env.js";
import { viteRootEnv } from "../vite-root.js";
import { killOnExit } from "./cleanup.js";
import { recordGroup, watchGroup, type GroupLifeline } from "../launcher/owned.js";
import { candidatePorts } from "./find.js";
import { groupListeningPorts } from "./listening.js";
import { httpProbe, LOCAL_HOSTS, originOf, type Probe } from "./probe.js";

export type SpawnFn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export interface StartOptions {
  /** Extra arguments for the dev script, e.g. ["--port", "5180"]. */
  args?: readonly string[];
  /**
   * Run this command in this folder instead of the project's dev script: an Nx target, started at the
   * workspace root (`npx nx run shop:serve`). `args` are still added at the end.
   */
  run?: { command: string; args: readonly string[]; cwd: string };
  /** Extra environment for the server (on top of process.env, BROWSER=none and FORCE_COLOR=0). */
  env?: Record<string, string | undefined>;
  /** How long to wait for a server that prints nothing to be ready (default 60 s; ten times that while it keeps printing). */
  timeoutMs?: number;
  /** How often the ports are tried while waiting (default 250 ms). */
  pollMs?: number;
  /** How long `stop()` waits after SIGTERM before it kills the process group (default 3 s). */
  killGraceMs?: number;
  /** Receives the server's output as it arrives. */
  onOutput?: (text: string) => void;
  platform?: NodeJS.Platform;
  spawn?: SpawnFn;
  probe?: Probe;
  /** Ports to watch instead of `candidatePorts(project)`. */
  ports?: readonly number[];
  /**
   * The TCP ports the started process group (its id is the spawned pid) listens on. Asked once, when
   * the timeout passes, for `DevServerStartError.listening`. Default: `groupListeningPorts`.
   */
  listening?: (pgid: number) => Promise<number[]>;
  /**
   * Stops the started process group if this process dies without `stop()` and without its exit hooks (SIGKILL,
   * a fatal error, #1568). Default: `watchGroup` (../launcher/owned.ts). `released` once the group is gone.
   */
  lifeline?: (pgid: number) => GroupLifeline;
}

/** A dev server Inspa started. `stop()` ends it with every process it started; safe to call twice. */
export interface StartedDevServer {
  kind: "started";
  owned: true;
  url: string;
  pid: number | null;
  /** What told us it was ready: its banner, or its port answering. */
  readyBy: "banner" | "port";
  /** The command line that was run, for messages. */
  command: string;
  child: ChildProcess;
  /** Everything the server has printed so far (the last 64 KB). */
  output(): string;
  stop(): Promise<void>;
}

/** Thrown by `startDevServer`. The server, if it was started, is already stopped. */
export class DevServerStartError extends Error {
  constructor(
    message: string,
    readonly code: "no-script" | "spawn-failed" | "exited" | "timeout",
    readonly command: string | null,
    /** What the server printed before it failed. */
    readonly output: string,
    readonly exitCode: number | null = null,
    /** `timeout` only: the ports the server was listening on when the wait ended (empty: none, or unknown). */
    readonly listening: readonly number[] = [],
  ) {
    super(message);
    this.name = "DevServerStartError";
  }
}

/**
 * The command that runs `script` with a package manager. npm needs `--` before arguments meant for
 * the script; pnpm, yarn and bun pass them through (and pnpm and yarn 1 would hand the `--` on too).
 */
export function devCommand(packageManager: PackageManager, script: string, extra: readonly string[] = []): { command: string; args: string[] } {
  const args = ["run", script];
  if (extra.length) args.push(...(packageManager === "npm" ? ["--"] : []), ...extra);
  return { command: packageManager, args };
}

/**
 * What an app's own server is told, by its framework's own switches. Astro 7 puts its server in the background and exits
 * when an AI agent runs it. Create React App treats a lint error, or lint settings that don't load, as a broken build,
 * and a broken build never updates the page: the app is linted by whoever builds it, not here.
 */
export const SERVER_ENV = { ASTRO_DEV_BACKGROUND: "0", DISABLE_ESLINT_PLUGIN: "true" };

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

const BANNERS: readonly RegExp[] = [
  // Vite, React Router, Remix (Vite), Next 13+, Create React App ("Local:"), Astro ("Local" without a colon).
  /\bLocal:?\s+(https?:\/\/[^\s,]+)/,
  // Next 12 and older.
  /started server on \S+,? url: (https?:\/\/[^\s,]+)/,
  // webpack-dev-server 4+ and 3.
  /\[webpack-dev-server\] (?:Loopback|Project is running at):?\s+(https?:\/\/[^\s,]+)/,
  /Project is running at:?\s+(https?:\/\/[^\s,]+)/,
  // Remix's classic app server.
  /\[remix-serve\] (https?:\/\/[^\s,]+)/,
  /Remix App Server started at (https?:\/\/[^\s,]+)/,
];

/** The URL in a dev server's "ready" banner, or undefined while there is none in `output`. */
export function parseReadyBanner(output: string): string | undefined {
  const text = output.replace(ANSI, "");
  for (const re of BANNERS) {
    const url = text.match(re)?.[1];
    if (url) return url.replace(/\/\/(0\.0\.0\.0|\[::\])(?=[:/]|$)/, "//localhost").replace(/\/+$/, "");
  }
  return undefined;
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Signal the server and everything it started: its process group, or the task tree on Windows. */
function killTree(child: ChildProcess, windows: boolean, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (pid === undefined) return;
  try {
    if (windows) spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else process.kill(-pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Run the project's dev script and resolve when its server is ready. Rejects with a
 * `DevServerStartError` (no dev script, the command cannot be run, it exits first, or the timeout
 * passes); the process tree is gone by the time it rejects.
 */
export async function startDevServer(project: DetectedProject, opts: StartOptions = {}): Promise<StartedDevServer> {
  if (!project.devScript && !opts.run) {
    throw new DevServerStartError(
      `No dev script to start in ${project.dir}: package.json has no "dev", "start", "develop" or "serve" script that runs a dev server.`,
      "no-script",
      null,
      "",
    );
  }
  const windows = (opts.platform ?? process.platform) === "win32";
  const spawn = opts.spawn ?? nodeSpawn;
  const probe = opts.probe ?? httpProbe;
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const { command, args } = opts.run
    ? { command: opts.run.command, args: [...opts.run.args, ...(opts.args ?? [])] }
    : devCommand(project.packageManager, project.devScript!.name, opts.args);
  const commandLine = [command, ...args].join(" ");

  // Servers that answer before we start are someone else's: their ports cannot tell us ours is ready.
  const watched = (opts.ports ?? candidatePorts(project)).flatMap((port) => LOCAL_HOSTS.map((host) => originOf(host, port)));
  const answers = async (url: string) => (await probe(url + "/", { timeoutMs: 1000, maxBytes: 1 })) !== null;
  const before = await Promise.all(watched.map(answers));
  const urls = watched.filter((_, i) => !before[i]);

  // Each adds to the NODE_OPTIONS of the one before.
  const vite = viteRootEnv(project.dir);
  const data = { ...vite, ...dataEnv(project.dir, { ...process.env, ...vite }) };
  const sample = { ...data, ...sampleEnv(project.dir, { ...process.env, ...data }) };
  const jsx = { ...sample, ...tsJsxEnv(project.dir, { ...process.env, ...sample }) };
  const next = nextEnv(project.dir, { ...process.env, ...jsx });
  let child: ChildProcess;
  const spawnedAfter = Date.now();
  try {
    child = spawn(command, args, {
      cwd: opts.run?.cwd ?? project.dir,
      stdio: ["ignore", "pipe", "pipe"],
      // Its own process group, so stop() reaches the package manager, the shell and the server.
      detached: !windows,
      // npm, pnpm and yarn are .cmd shims on Windows, which only a shell can run.
      shell: windows,
      windowsHide: true,
      // INSPA_KIT_DIR (#713): where inspa's wireframe kit is, for drafts that import it (../kit-dir.ts).
      env: {
        ...process.env,
        ...kitEnv(),
        ...jsx,
        ...next,
        ...SERVER_ENV,
        BROWSER: "none",
        FORCE_COLOR: "0",
        ...opts.env,
      },
    });
  } catch (e) {
    throw new DevServerStartError(`Could not run \`${commandLine}\`: ${(e as Error).message}`, "spawn-failed", commandLine, "");
  }
  // Under the desktop app, so the app can stop it even if this session is killed first (#1466).
  recordGroup(child, spawnedAfter, "dev server");
  // And when this process is killed outright (SIGKILL, a fatal error), when no hook of ours runs (#1568).
  const lifeline = child.pid !== undefined && !windows ? (opts.lifeline ?? ((pgid) => watchGroup(pgid, { graceMs: opts.killGraceMs })))(child.pid) : undefined;

  let output = "";
  let exited = child.exitCode !== null || child.signalCode !== null;
  const exit = new Promise<void>((resolve) => {
    child.once("exit", () => {
      exited = true;
      resolve();
    });
    child.once("error", () => resolve());
  });

  // If this process ends without stop() (exit, Ctrl+C, a closed terminal, kill), do not leave the server behind.
  const forget = killOnExit(() => killTree(child, windows, "SIGTERM"));

  let stopping: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    stopping ??= (async () => {
      forget();
      const pid = child.pid;
      if (pid === undefined) return;
      if (windows) {
        if (!exited) killTree(child, true, "SIGTERM");
        await exit;
        return;
      }
      // The package manager can be gone while the server it started still runs: go by the group.
      const grace = Date.now() + (opts.killGraceMs ?? 3000);
      if (groupAlive(pid)) killTree(child, false, "SIGTERM");
      while (groupAlive(pid) && Date.now() < grace) await sleep(25);
      if (groupAlive(pid)) killTree(child, false, "SIGKILL");
      for (let i = 0; i < 80 && groupAlive(pid); i++) await sleep(25);
      // Gone: the lifeline has nothing left to stop. Still there: it stops the group when this process ends.
      if (!groupAlive(pid)) lifeline?.release();
      if (!exited) await Promise.race([exit, sleep(2000)]);
    })();
    return stopping;
  };

  return new Promise<StartedDevServer>((resolve, reject) => {
    let done = false;
    let heard = spawnedAfter;
    const fail = (code: DevServerStartError["code"], message: string, exitCode: number | null = null, listening: readonly number[] = []) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void stop().then(() => reject(new DevServerStartError(message, code, commandLine, output, exitCode, listening)));
    };
    const ready = (url: string, readyBy: StartedDevServer["readyBy"]) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ kind: "started", owned: true, url, pid: child.pid ?? null, readyBy, command: commandLine, child, output: () => output, stop });
    };
    const onData = (buf: Buffer | string) => {
      const text = buf.toString();
      output = (output + text).slice(-64 * 1024);
      heard = Date.now();
      opts.onOutput?.(text);
      if (done) return;
      const url = parseReadyBanner(output);
      if (url) ready(url, "banner");
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("error", (e) => fail("spawn-failed", `Could not run \`${commandLine}\`: ${e.message}`));
    child.once("exit", (code, signal) => {
      // Let the last output arrive first: it is what explains the failure.
      setTimeout(() => {
        const how = code !== null ? `code ${code}` : `signal ${signal}`;
        fail("exited", `\`${commandLine}\` exited (${how}) before its dev server was ready.\n${output.replace(ANSI, "").trim()}`.trim(), code);
      }, 50);
    });
    const giveUp = () => {
      // Still building, and saying so.
      const left = Math.min(heard + timeoutMs, spawnedAfter + timeoutMs * 10) - Date.now();
      if (left > 0) return void (timer = setTimeout(giveUp, left));
      // Before it is stopped: is it listening somewhere? That is a different failure, with its own fix.
      const pid = child.pid;
      const asked = pid === undefined || exited ? Promise.resolve([]) : (opts.listening ?? groupListeningPorts)(pid).catch(() => []);
      void asked.then((listening) =>
        fail("timeout", `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for \`${commandLine}\` to start its dev server.`, null, listening),
      );
    };
    let timer = setTimeout(giveUp, timeoutMs);
    void (async () => {
      while (!done && urls.length) {
        await sleep(opts.pollMs ?? 250);
        for (const url of urls) {
          if (done) return;
          if (await answers(url)) return ready(url, "port");
        }
      }
    })();
  });
}
