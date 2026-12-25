/**
 * Dev server manager for the desktop app (#1479). The app owns the project's dev server for the whole
 * session: it starts, stops and restarts it, keeps its output for the "Details" view, and says in one
 * plain sentence why it stopped. Nothing here reads the project: the caller (the project detector, the
 * launcher route) passes the directory, the package manager or the full command, and the port.
 */
import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import { createServer } from "node:net";
import { getFreePort, waitForHttp } from "@inspa/core";
import { SERVER_ENV, parseReadyBanner } from "../attach/start.js";
import { appEnv } from "../app-env.js";
import { ENV_TARGET } from "./env.js";
import { recordGroup } from "./owned.js";

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

export type CrashKind = "port-in-use" | "install-needed" | "missing-env" | "syntax-error" | "timeout" | "stopped";

export type DevServerStatus =
  | { state: "stopped" }
  | { state: "starting" }
  | { state: "running"; url: string }
  | { state: "crashed"; reason: string; kind: CrashKind };

export interface DevServerManagerOptions {
  /** The project directory the dev server runs in. */
  dir: string;
  /** Package manager that runs the script. Default `npm` (the project detector's answer goes here). */
  pm?: PackageManager;
  /** Script to run. Default `dev`. */
  script?: string;
  /** Args passed to the script; `{port}` is replaced. Default `--port {port}`. */
  args?: string[];
  /** A full command (argv, `{port}` replaced) instead of `<pm> run <script>`. It is run without a shell. */
  command?: string[];
  /** Port to use. Default: a free port picked at the first start. Either way it is kept across restarts. */
  port?: number;
  /** How long a starting app may print nothing and show no page before it counts as failed. Default 2 minutes. */
  timeoutMs?: number;
  /** Lines of output kept. Default 2,000. */
  maxLines?: number;
  /** Extra environment for the dev server. */
  env?: Record<string, string>;
}

export interface DevServerManager {
  /** Start the dev server. Resolves with the status once it is running or has failed. No-op when it already runs. */
  start(): Promise<DevServerStatus>;
  /** Stop the dev server and its whole process tree. Resolves when it is gone. */
  stop(): Promise<void>;
  /** Stop, then start on the same port. */
  restart(): Promise<DevServerStatus>;
  status(): DevServerStatus;
  /** The port the dev server uses, once one is known. */
  port(): number | undefined;
  /** The kept output, oldest line first, without ANSI codes. */
  logs(): string[];
  /** Get each new output line. Returns the unsubscribe function. */
  subscribe(listener: (line: string) => void): () => void;
  /** Get each status change. Returns the unsubscribe function. */
  onStatus(listener: (status: DevServerStatus) => void): () => void;
}

const isWindows = process.platform === "win32";
/** The longest a start is waited for while the app keeps printing: a large webpack app says how far it is for minutes. */
const LONGEST_START_MS = 10 * 60_000;

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;

/** Remove ANSI colour, cursor and title sequences. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

/** The command that runs `script` with `pm`, passing `args` on to the script. */
export function devCommand(pm: PackageManager, script: string, args: string[]): string[] {
  // npm needs `--` before the script's own args; pnpm, yarn and bun pass them on as they are.
  return pm === "npm" ? ["npm", "run", script, "--", ...args] : [pm, "run", script, ...args];
}

function lastLineOf(lines: string[]): string | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]?.trim();
    if (line) return line;
  }
  return undefined;
}

/** Say in one sentence why the dev server stopped, from its output. */
export function classifyCrash(lines: string[], ctx: { port?: number; pm?: PackageManager } = {}): { kind: CrashKind; reason: string } {
  const tail = lines.slice(-200);
  const text = tail.join("\n");
  const pm = ctx.pm ?? "npm";

  const portLine = text.match(/EADDRINUSE[^\n]*?(?::|port )(\d{2,5})\b|[Pp]ort (\d{2,5}) is (?:already )?in use/);
  if (portLine || /EADDRINUSE|address already in use/i.test(text)) {
    const port = portLine?.[1] ?? portLine?.[2] ?? ctx.port;
    return { kind: "port-in-use", reason: `${port ? `Port ${port}` : "The port"} is already in use by another program.` };
  }

  // A file:line right before a SyntaxError (Node), or `file:line:col: ERROR:` (esbuild, Vite).
  const esbuild = text.match(/^\s*(?:[✘X]\s*\[ERROR\][^\n]*\n\s*)?(\S[^\n:]*\.[cm]?[jt]sx?):(\d+):\d+:(?: ERROR:)?/m);
  if (/SyntaxError|\[ERROR\]| ERROR: /.test(text)) {
    let file: string | undefined;
    let line: string | undefined;
    const idx = tail.findIndex((l) => /SyntaxError/.test(l));
    for (let i = idx; i >= 0 && i >= idx - 12 && !file; i--) {
      const m = tail[i]?.match(/^\s*(?:at\s+)?(?:file:\/\/)?((?:[A-Za-z]:)?[^\s:()]+\.[cm]?[jt]sx?):(\d+)/);
      if (m) [, file, line] = m;
    }
    if (!file && esbuild) [, file, line] = esbuild;
    if (file) return { kind: "syntax-error", reason: `There is a syntax error in ${file} on line ${line}.` };
  }

  const mod = text.match(/Cannot find (?:module|package) '([^']+)'/);
  const bin = text.match(
    /(?:sh: (?:\d+: )?|command not found: )([\w@/.-]+)(?:: (?:command )?not found)?|'([^']+)' is not recognized as an internal or external command/,
  );
  const isLocalFile = (spec: string) => /^(?:\.|\/|[A-Za-z]:|file:)/.test(spec);
  if (mod?.[1] && !isLocalFile(mod[1])) {
    return { kind: "install-needed", reason: `The package "${mod[1]}" is missing, so the project's packages need to be installed (${pm} install).` };
  }
  if (bin && /not found|not recognized/.test(bin[0])) {
    return {
      kind: "install-needed",
      reason: `The command "${bin[1] ?? bin[2]}" is missing, so the project's packages need to be installed (${pm} install).`,
    };
  }

  const env =
    text.match(/[Mm]issing (?:required )?(?:env(?:ironment)?(?: variable)?|env var)s?:? [`'"]?([A-Z][A-Z0-9_]+)/) ??
    text.match(/(?:[Ee]nv(?:ironment)? variable|env var) [`'"]?([A-Z][A-Z0-9_]+)[`'"]? (?:is )?(?:required|missing|not set|not defined|undefined)/) ??
    text.match(/\b([A-Z][A-Z0-9]*_[A-Z0-9_]+)[`'"]? (?:is )?(?:required|missing|not set|must be set)/);
  if (env) return { kind: "missing-env", reason: `The setting ${env[1]} is missing from the project's environment file (${ENV_TARGET}).` };

  const last = lastLineOf(lines);
  return { kind: "stopped", reason: last ? `The dev server stopped: ${last}` : "The dev server stopped." };
}

/** True when something already listens on `port` (checked on IPv4 loopback and on all interfaces). */
async function portInUse(port: number): Promise<boolean> {
  const busy = (host?: string) =>
    new Promise<boolean>((resolve) => {
      const srv = createServer();
      srv.once("error", (e: NodeJS.ErrnoException) => resolve(e.code === "EADDRINUSE"));
      srv.listen(port, host, () => srv.close(() => resolve(false)));
    });
  return (await busy("127.0.0.1")) || (await busy());
}

/**
 * Signal the dev server's whole process tree, the way core's devserver.ts does: `taskkill /T /F` on Windows,
 * the process group elsewhere (the child is spawned detached, so it leads a group that holds the package
 * manager, the shell and the server). Unlike core's, it also works after the leader exited, which stop()
 * needs to clear out a child that outlived its parent.
 */
function signalTree(pid: number, signal: NodeJS.Signals): void {
  try {
    if (isWindows) spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      /* already gone */
    }
  }
}

function treeAlive(pid: number): boolean {
  if (isWindows) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface Run {
  child: ChildProcess;
  exited: Promise<void>;
  /** Set by stop(): the exit that follows is not a crash. */
  stopping: boolean;
  cleanup: () => void;
}

export function createDevServerManager(options: DevServerManagerOptions): DevServerManager {
  const pm = options.pm ?? "npm";
  const timeoutMs = options.timeoutMs ?? 120_000;
  const maxLines = options.maxLines ?? 2000;

  let status: DevServerStatus = { state: "stopped" };
  let port = options.port;
  let run: Run | undefined;
  let starting: Promise<DevServerStatus> | undefined;
  let stopping: Promise<void> | undefined;
  /** Bumped by every start and stop, so a start that was overtaken notices and backs off. */
  let gen = 0;
  const lines: string[] = [];
  const lineListeners = new Set<(line: string) => void>();
  const statusListeners = new Set<(status: DevServerStatus) => void>();

  const setStatus = (next: DevServerStatus) => {
    status = next;
    for (const l of [...statusListeners]) l(next);
  };

  const addLine = (raw: string) => {
    const line = stripAnsi(raw).replace(/\r/g, "");
    lines.push(line);
    if (lines.length > maxLines) lines.splice(0, lines.length - maxLines);
    for (const l of [...lineListeners]) l(line);
  };

  /** Split a stream into lines; a last line without a newline is flushed when the stream ends. */
  const lineReader = (stream: NodeJS.ReadableStream | null) => {
    if (!stream) return;
    let rest = "";
    stream.on("data", (buf: Buffer) => {
      const parts = (rest + buf.toString()).split("\n");
      rest = parts.pop() ?? "";
      for (const p of parts) addLine(p);
    });
    stream.on("end", () => {
      if (rest) addLine(rest);
      rest = "";
    });
  };

  const crash = (kind?: CrashKind, reason?: string) => {
    const c = kind && reason ? { kind, reason } : classifyCrash(lines, { port, pm });
    setStatus({ state: "crashed", ...c });
  };

  const killRun = async (r: Run): Promise<void> => {
    r.stopping = true;
    const pid = r.child.pid;
    if (pid === undefined) return;
    const alive = () => r.child.exitCode === null && r.child.signalCode === null;
    if (alive()) signalTree(pid, "SIGTERM");
    // Give the tree 3s to leave, then force it. The leader can be gone while a child still holds the port.
    const deadline = Date.now() + 3000;
    while ((alive() || treeAlive(pid)) && Date.now() < deadline) await sleep(25);
    if (alive() || treeAlive(pid)) signalTree(pid, "SIGKILL");
    await r.exited;
    for (let i = 0; i < 80 && treeAlive(pid); i++) await sleep(25);
    r.cleanup();
  };

  const doStart = async (g: number): Promise<DevServerStatus> => {
    if (gen !== g) return status; // stopped meanwhile
    try {
      port ??= await getFreePort();
    } catch (e) {
      crash("stopped", `The dev server stopped: ${(e as Error).message}`);
      return status;
    }
    const busy = await portInUse(port);
    if (gen !== g) return status; // stopped meanwhile
    if (busy) {
      crash("port-in-use", `Port ${port} is already in use by another program.`);
      return status;
    }

    const named = options.command ? (options.command[1] === "run" ? options.command[2] : undefined) : (options.script ?? "dev");
    const app = await appEnv(options.dir, { port, script: named, say: addLine });
    if (gen !== g) return status;
    const sub = (a: string) => a.replace("{port}", String(port));
    const custom = options.command?.map(sub);
    const argv = app.run
      ? [...app.run, "--port", String(port)]
      : (custom ?? devCommand(pm, options.script ?? "dev", (options.args ?? ["--port", "{port}"]).map(sub)));
    const bin = argv[0] ?? "";
    // npm.cmd and friends need a shell on Windows, also when the launcher names the manager by its full path
    // (a custom command): without one, Node refuses to spawn a .cmd (EINVAL), and a bare `npm` is not found at all.
    const viaShell = isWindows && !app.run && (!custom || /\.(cmd|bat)$/i.test(bin) || /^(npm|npx|pnpm|yarn|corepack)$/i.test(bin));
    // Typed as plain SpawnOptions: with a non-literal `shell`, spawn's stdio overloads don't resolve.
    const spawnOptions: SpawnOptions = {
      cwd: options.dir,
      stdio: ["ignore", "pipe", "pipe"],
      detached: !isWindows,
      shell: viaShell,
      windowsHide: true,
      env: { ...process.env, ...app.env, FORCE_COLOR: "0", BROWSER: "none", ...SERVER_ENV, PORT: String(port), ...options.env },
    };
    const after = Date.now();
    let said = "";
    let heard = after;
    const listen = (line: string) => {
      said = `${said}${line}\n`.slice(-64 * 1024);
      heard = Date.now();
    };
    lineListeners.add(listen);
    const child: ChildProcess = spawn(viaShell && /\s/.test(bin) ? `"${bin}"` : bin, argv.slice(1), spawnOptions);
    recordGroup(child, after, "dev server");
    lineReader(child.stdout);
    lineReader(child.stderr);

    let spawnError: Error | undefined;
    // Last resort: never orphan the dev server when this process exits.
    const onParentExit = () => child.pid !== undefined && signalTree(child.pid, "SIGKILL");
    process.once("exit", onParentExit);
    const me: Run = {
      child,
      stopping: false,
      cleanup: () => process.off("exit", onParentExit),
      exited: new Promise<void>((resolve) => {
        child.once("error", (e) => {
          spawnError = e;
          resolve();
        });
        // "close" comes after the output streams ended, so the last lines are in the buffer. Don't wait
        // for it for long: a child that outlived the leader can hold the streams open.
        child.once("exit", () => {
          const t = setTimeout(resolve, 500);
          child.once("close", () => {
            clearTimeout(t);
            resolve();
          });
        });
      }),
    };
    run = me;
    void me.exited.then(() => {
      if (me.stopping) return;
      // It went away by itself: before it listened, or later while running.
      if (child.pid !== undefined) signalTree(child.pid, "SIGKILL");
      me.cleanup();
      if (run === me) run = undefined;
      if (spawnError) crash("install-needed", `"${bin}" could not be started, so it needs to be installed first.`);
      else crash();
    });

    let url = `http://localhost:${port}/`;
    // A script that starts its server through another one can lose the port on the way: go where the app says it is.
    const elsewhere = () => {
      const at = parseReadyBanner(said);
      return at && (!at.startsWith("http:") || new URL(at).port !== String(port)) ? `${at}/` : undefined;
    };
    const gone = () => (run !== me || me.stopping ? "gone" : Date.now() - heard > timeoutMs ? "quiet" : undefined);
    try {
      await waitForHttp(url, LONGEST_START_MS, () => gone() ?? elsewhere()).catch(async (e: unknown) => {
        const at = elsewhere();
        if (gone() || !at) throw e;
        url = at;
        if (at.startsWith("http:")) await waitForHttp(at, LONGEST_START_MS, gone);
      });
    } catch {
      if (run === me && !me.stopping) {
        // Still alive but never answered.
        await killRun(me);
        if (run === me) run = undefined;
        crash("timeout", `Your app started but showed no page within ${Math.round(timeoutMs / 1000)} seconds.`);
      }
      return status;
    } finally {
      lineListeners.delete(listen);
    }
    if (run === me && !me.stopping) setStatus({ state: "running", url });
    return status;
  };

  const start = (): Promise<DevServerStatus> => {
    if (starting) return starting;
    if (status.state === "running") return Promise.resolve(status);
    const g = ++gen;
    setStatus({ state: "starting" });
    const p: Promise<DevServerStatus> = (stopping ?? Promise.resolve())
      .then(() => doStart(g))
      .finally(() => {
        if (starting === p) starting = undefined;
      });
    starting = p;
    return p;
  };

  const stop = (): Promise<void> => {
    if (stopping) return stopping;
    const r = run;
    gen++;
    run = undefined;
    starting = undefined;
    if (r) r.stopping = true;
    setStatus({ state: "stopped" });
    if (!r) return Promise.resolve();
    const p = killRun(r).finally(() => {
      if (stopping === p) stopping = undefined;
    });
    stopping = p;
    return p;
  };

  return {
    start,
    stop,
    restart: async () => {
      await stop();
      return start();
    },
    status: () => status,
    port: () => port,
    logs: () => [...lines],
    subscribe: (listener) => {
      lineListeners.add(listener);
      return () => void lineListeners.delete(listener);
    },
    onStatus: (listener) => {
      statusListeners.add(listener);
      return () => void statusListeners.delete(listener);
    },
  };
}
