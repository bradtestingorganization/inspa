/**
 * `inspa desktop`: start the desktop launcher (#1464), a loopback server that needs no project and
 * opens projects on request. The server, its routes and how to add one are described in server.ts.
 *
 *     inspa desktop [--port <port>] [--no-open] [--json]
 *
 * `--json` prints exactly one line, `{"url","token","pid"}`, for the desktop shell that spawned it:
 * load `url`, send `token` as `X-Inspa-Token` from non-browser code. Ctrl+C (SIGINT/SIGTERM), or the
 * terminal that ran it closing (SIGHUP), closes the launcher and stops every project session and dev server
 * it started, including one that is still starting.
 */
import { getVersion, openBrowser, type CliIO } from "../index.js";
import { launcherInfoPath, writeLauncherInfo } from "./reach.js";
import { describeDropped, prepareRuntimeEnv } from "./runtime.js";
import type { LaunchProject } from "./session.js";
import { startLauncherServer, type LauncherServer } from "./server.js";

export {
  startLauncherServer,
  type LauncherCall,
  type LauncherContext,
  type LauncherReply,
  type LauncherRoute,
  type LauncherServer,
  type LauncherServerOptions,
} from "./server.js";
export { createProjectSessions, OpenError, type ProjectSession, type ProjectSessions, type ProjectSessionsOptions } from "./session.js";

export const DESKTOP_HELP = `Usage: inspa desktop [options]

Start the Inspa launcher: a local server that runs without a project and opens
projects on request. The Inspa desktop app runs this for you.

Options:
  -p, --port <port>  Port for the launcher (default 0: any free port)
      --no-open      Don't open the browser, just print the URL
      --json         Print one JSON line {"url","token","pid"} instead of text
  -h, --help         Show this help
`;

export interface DesktopOptions {
  port: number;
  open: boolean;
  json: boolean;
  help: boolean;
}

/** Parse `inspa desktop`'s arguments. Throws an Error with the reason on bad input. */
export function parseDesktopArgs(argv: readonly string[]): DesktopOptions {
  const opts: DesktopOptions = { port: 0, open: true, json: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    const eq = raw.startsWith("--") ? raw.indexOf("=") : -1;
    const name = eq > 0 ? raw.slice(0, eq) : raw;
    // `case` labels are what the docs drift tests read (cli-docs.test.ts and commands-drift.test.mjs, next to the docs in Inspa Cloud).
    switch (name) {
      case "-h":
      case "--help":
        opts.help = true;
        break;
      case "--no-open":
        opts.open = false;
        break;
      case "--json":
        opts.json = true;
        break;
      case "-p":
      case "--port": {
        const v = eq > 0 ? raw.slice(eq + 1) : argv[++i];
        const port = Number(v);
        if (v === undefined || v === "" || !Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`--port must be 0-65535 (got "${v ?? ""}")`);
        opts.port = port;
        break;
      }
      default:
        throw new Error(name.startsWith("-") ? `Unknown option: ${name}` : `Unexpected argument: ${name}`);
    }
  }
  return opts;
}

/**
 * The signals that close the launcher. SIGHUP is the terminal window (or the desktop app that ran it) going
 * away: without a handler Node dies at once, and the dev servers the launcher started were left running (#1570).
 */
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export interface HomeOptions {
  port: number;
  open: boolean;
  json: boolean;
  /** The project `inspa` was run in: first in the list, opened with what was typed after `inspa`. */
  project?: LaunchProject;
}

export interface DesktopDeps {
  openBrowser?: (url: string) => void;
  /** Called once the launcher is up (tests stop it through this). */
  onStart?: (launcher: LauncherServer) => void;
}

/** Run `inspa desktop`. Resolves with the exit code after Ctrl+C (SIGINT/SIGTERM), or at once on bad arguments. */
export async function runDesktop(argv: readonly string[], io: CliIO, deps: DesktopDeps = {}): Promise<number> {
  let opts: DesktopOptions;
  try {
    opts = parseDesktopArgs(argv);
  } catch (e) {
    io.err(`${(e as Error).message}\n\n${DESKTOP_HELP}`);
    return 1;
  }
  if (opts.help) {
    io.out(DESKTOP_HELP);
    return 0;
  }
  return serveHome(opts, io, deps);
}

/** Serve Home until Ctrl+C. */
export async function serveHome(opts: HomeOptions, io: CliIO, deps: DesktopDeps = {}): Promise<number> {
  // In the desktop app: the login shell's PATH, read while the server starts, before anything is spawned (runtime.ts).
  const runtime = prepareRuntimeEnv();
  let launcher: LauncherServer;
  try {
    launcher = await startLauncherServer({ port: opts.port, version: getVersion(), ...(opts.project ? { project: opts.project } : {}) });
  } catch (e) {
    io.err(`inspa: could not start: ${(e as Error).message}\n`);
    return 1;
  }
  const { dropped, warning } = await runtime;
  // Said, not silently fixed: a `.` on PATH would have run a project's own `./node` or `./npm` (runtime.ts).
  if (warning) io.err(`inspa: ${warning}\n`);
  if (dropped.length) io.err(`inspa: left ${describeDropped(dropped)} out of PATH: not full folder paths\n`);
  if (opts.json) io.out(JSON.stringify({ url: launcher.url, token: launcher.token, pid: launcher.pid }) + "\n");
  else {
    if (opts.port !== 0 && launcher.port !== opts.port) io.out(`Port ${opts.port} is busy, using ${launcher.port}.\n`);
    io.out(`\nInspa is running at ${launcher.url}\nPress Ctrl+C to stop.\n`);
  }
  if (opts.open) (deps.openBrowser ?? openBrowser)(launcher.url);
  // Where this launcher is, for a project's editor whose Inspa logo goes home to it (reach.ts). Best effort: without
  // the record, the editor starts a launcher of its own.
  let dropInfo = () => {};
  try {
    dropInfo = writeLauncherInfo(launcherInfoPath(), { url: launcher.url, pid: launcher.pid, version: getVersion() });
  } catch {
    // an unwritable config folder
  }
  const forget = () => {
    try {
      dropInfo();
    } catch {
      // already gone
    }
  };
  process.once("exit", forget);

  return new Promise<number>((resolve) => {
    let stopping: Promise<void> | undefined;
    const stop = () =>
      (stopping ??= (async () => {
        for (const signal of STOP_SIGNALS) process.off(signal, stop);
        process.off("exit", forget);
        forget();
        await launcher.close();
        resolve(0);
      })());
    for (const signal of STOP_SIGNALS) process.on(signal, stop);
    deps.onStart?.({ ...launcher, close: stop });
  });
}
