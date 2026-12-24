/**
 * Which dev server does `inspa` open, and who owns it? (#1428, zero-config install)
 *
 *   const plan = planDevServer({ cwd, url, out });   // throws ConnectError: unknown project and no --url
 *   plan.project                                     // the `detectProject` result for cwd
 *   const dev = await plan.connect();                // throws ConnectError when the start fails; its message says
 *                                                    // what happened, why and the fix (./failure.ts, #1447)
 *   dev.url; dev.how                                 // "url" | "attached" | "started"
 *   dev.started                                      // the server Inspa started; undefined otherwise
 *   await dev.stop();                                // stops only a server Inspa started
 *
 * The order:
 * 1. `--url` wins: that address is used as given, nothing is detected, probed or started.
 * 2. A project whose framework is `unknown` (and no `--url`) is refused, with what was looked for.
 * 3. A dev server of this project that is already running is attached to (`findRunningDevServer`:
 *    the usual ports, then any port a process of the folder listens on, #1569). One line names its URL
 *    and process. It is the developer's process: `stop()` leaves it running.
 * 3b. None answers, but one of the project's dev server processes started less than a minute ago
 *    (./starting.ts): Inspa says so and waits up to `STARTING_WAIT_MS` for it to answer, then attaches.
 *    Only when it does not answer in time, or exits, does Inspa start its own: two servers of one
 *    project are never started into a race for one port.
 * 3c. None answers and none is starting, but a server on one of the framework's usual ports takes a request
 *    and keeps it (./silent.ts, #1617: `next dev` compiles a page on its first request, which takes longer
 *    than the search waits, however long ago the server started): Inspa says so, waits up to
 *    `STARTING_WAIT_MS` for its first answer, then looks again and attaches when the server is the project's.
 *    A port that refuses or breaks the connection at once costs nothing, and a port whose process is known
 *    to run outside the project is not waited for.
 * 4. Otherwise the detected dev script is run with the detected package manager (`startDevServer`).
 *    One line names the exact command first. `stop()` ends that process tree, and only that one.
 *    A Create React App whose port nothing sets (no `PORT` in the environment, its .env files or its script)
 *    gets a free port in `PORT`, as the launcher gives every app (#1690): `react-scripts start` with no
 *    terminal quits ("Something is already running on port 3000", code 0) when 3000 is taken, where Vite
 *    and Next move to the next port, so another app on 3000, or one that takes it a moment later, made the start fail.
 *
 * Step 3 also accepts a server that `findRunningDevServer` turned down only because its process runs
 * above the project folder, in the same repo: `nx serve web` and `vite apps/web` run at the repo root.
 * Such a server must still answer like the project's framework, and when the repo has more than one
 * app it must serve this project's own package.json (a Vite-family server serves its root folder), so
 * a sibling app's server is never taken for this one. If that cannot be shown, Inspa starts its own.
 *
 * Step 4 never takes another app's server for the one it started: `startDevServer` counts a server as
 * ready when a watched port starts to answer, and on a machine where other dev servers come and go
 * (a second project, a test run) a neighbour can take the next port at that moment. So the probe handed
 * to it (`ownedProbe`) only lets a port "answer" when the server there passes the same ownership check
 * as step 3. The server's own "ready" banner is not affected.
 */
import path from "node:path";
import { getFreePort } from "@inspa/core";
import { detectProject, nodeDetectFs, portArgs, type DetectedProject, type DetectFs } from "../detect/index.js";
import { findWorkspace, listApps, nodeWorkspaceFs } from "../workspace/index.js";
import { findRunningDevServer, fingerprint, isInside, type AttachedDevServer, type FindOptions, type FindResult } from "./find.js";
import { httpProbe, type Probe } from "./probe.js";
import type { ProjectFiles } from "../diagnose/index.js";
import { explainStartFailure, formatStartFailure, type StartFailureReport } from "./failure.js";
import { findSilentListeners, holdRequests, type AnswerOutcome, type HeldRequests, type SilentListener } from "./silent.js";
import { devCommand, DevServerStartError, startDevServer, type StartedDevServer, type StartOptions } from "./start.js";
import { commandOf, findStartingDevServer, looksLikeDevServer, processAlive, type StartingProcess } from "./starting.js";

/** How long `inspa` waits for a dev server of the project that is still starting (#1569). */
export const STARTING_WAIT_MS = 30_000;

/** A failure with a message that is ready to show to the user. */
export class ConnectError extends Error {
  constructor(
    message: string,
    /** Set when the project's dev server was started and failed: the same words, in parts (./failure.ts). */
    readonly failure?: StartFailureReport,
  ) {
    super(message);
  }
}

/** The repo around a project: its root folder and how many runnable apps it has. */
export interface RepoInfo {
  root: string;
  apps: number;
}

/** Everything `planDevServer` reaches outside for. Tests replace these. */
export interface ConnectDeps {
  detect?: (dir: string) => DetectedProject;
  find?: (project: DetectedProject, opts?: FindOptions) => Promise<FindResult>;
  start?: (project: DetectedProject, opts?: StartOptions) => Promise<StartedDevServer>;
  /** The workspace `dir` belongs to, or null for a single-app repo. */
  repo?: (dir: string) => RepoInfo | null;
  probe?: Probe;
  /**
   * How to start a project that has no dev script of its own (an Nx target): a binary the project has
   * installed, its arguments and the folder to run it in. Never a command that could download a package
   * (`npx`, `dlx`, `bunx`): see `devStartFor` in ../workspace/pick.ts.
   */
  run?: {
    command: string;
    args: readonly string[];
    cwd: string;
    /** What to print for it, e.g. `nx run shop:serve`. */
    label: string;
  };
  /** Why a project with no dev script cannot be started, ready to show. Used in place of the "no dev script" message; nothing is started. */
  cannotStart?: string;
  fs?: DetectFs;
  /** The project folder's files, for the diagnosis of a failed start. Default: the folder on disk. */
  files?: ProjectFiles;
  /** This project's dev server processes that are still starting (./starting.ts, #1569). */
  starting?: (project: DetectedProject) => Promise<StartingProcess[]>;
  /** How long to wait for one of them to answer (default `STARTING_WAIT_MS`). */
  startingWaitMs?: number;
  /** Is a process still running? (default: signal 0) */
  alive?: (pid: number) => boolean;
  /** How often the wait looks again (default 500 ms). */
  pollMs?: number;
  /** The command line of a process, for naming a server Inspa saw but could not confirm (default: `ps`). */
  commandOf?: (pid: number) => Promise<string | null>;
  /** The usual ports where nothing answered and that are not known to be another app's (./silent.ts, #1617). */
  silent?: (project: DetectedProject, found: FindResult) => Promise<SilentListener[]>;
  /** Holds one request open at each address until one is answered (default `holdRequests`; the limit is `startingWaitMs`). */
  hold?: (urls: readonly string[], timeoutMs: number) => HeldRequests;
  /** How long an address has to refuse or break the connection before Inspa says it is waiting for it (default 300 ms). */
  silentGraceMs?: number;
  /** A free port for a Create React App Inspa starts with no port set (step 4, #1690). Default: the OS's (`getFreePort`). */
  freePort?: () => Promise<number>;
}

export interface ConnectOptions extends ConnectDeps {
  /** The project folder. */
  cwd: string;
  /** `--url`: the dev server to use, whatever the project is. */
  url?: string | undefined;
  out: (text: string) => void;
  /** How long a started server may take to be ready (default: `startDevServer`'s 60 s). */
  timeoutMs?: number | undefined;
}

export interface ConnectedDevServer {
  url: string;
  how: "url" | "attached" | "started";
  /** The server Inspa started. Undefined for `--url` and for a server it attached to. */
  started?: StartedDevServer;
  /** Stops the server Inspa started. Does nothing to a server it did not start. */
  stop(): Promise<void>;
}

export interface DevServerPlan {
  project: DetectedProject;
  /** `port`: where to start it, for a restart: the app's address must stay the one everything already uses. */
  connect(port?: number): Promise<ConnectedDevServer>;
}

/** The sentence the unknown-project and no-dev-script messages share (https://inspa.app/docs/troubleshooting.html quotes it). */
export const PASS_URL_HINT = "start your dev server yourself and pass its address with --url";

/** What a project is recognised by, for the message an unknown one gets. */
export const LOOKED_FOR =
  "a package.json that depends on Vite, Next.js, React Router, Remix, Astro, Create React App (react-scripts) or webpack, and a vite.config.* or next.config.* file";

export function unknownProjectMessage(project: DetectedProject): string {
  return (
    `Inspa can't tell what kind of app is in ${project.dir}${project.reason ? ` (${project.reason})` : ""}.\n` +
    `It looked for ${LOOKED_FOR}.\n` +
    `Run it from your app's folder, or ${PASS_URL_HINT}: inspa --url http://localhost:3000`
  );
}

/** `http://localhost:5173` and `http://localhost:5173/` are one address: always print the second. */
function normalise(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

function defaultRepo(dir: string): RepoInfo | null {
  const workspace = findWorkspace(dir, nodeWorkspaceFs);
  return workspace.single ? null : { root: workspace.root, apps: listApps(workspace, nodeWorkspaceFs).length };
}

function packageName(json: string | null): string | null {
  try {
    const name = (JSON.parse(json ?? "") as { name?: unknown }).name;
    return typeof name === "string" && name ? name : null;
  } catch {
    return null;
  }
}

/**
 * Among the servers that were turned down, one whose process runs above the project inside its repo
 * and that can still be tied to this project (see the header). Null when there is none.
 */
export async function findServerStartedAbove(
  project: DetectedProject,
  found: FindResult,
  deps: Pick<ConnectDeps, "repo" | "probe" | "fs"> = {},
): Promise<AttachedDevServer | null> {
  const above = found.checked.filter(
    (c) => c.verdict === "other-project" && c.verifiedBy === "cwd" && c.cwd !== null && !isInside(c.cwd, project.dir) && isInside(project.dir, c.cwd),
  );
  if (!above.length) return null;
  const repo = (deps.repo ?? defaultRepo)(project.dir);
  if (!repo) return null;
  const probe = deps.probe ?? httpProbe;
  const fs = deps.fs ?? nodeDetectFs;
  for (const check of above) {
    if (!isInside(check.cwd!, repo.root)) continue;
    const page = await probe(check.url + "/");
    if (!page) continue;
    const print = await fingerprint(project, check.url, page.body, probe, fs);
    if (!print.ok) continue;
    if (repo.apps !== 1) {
      // Several apps share this repo root: only a server that hands out this project's manifest is ours.
      let own: string | null;
      try {
        own = packageName(fs.readFile(path.join(project.dir, "package.json")));
      } catch {
        own = null;
      }
      const served = await probe(check.url + "/package.json", { maxBytes: 64 * 1024 });
      if (!own || !served || served.status !== 200 || packageName(served.body) !== own) continue;
    }
    return {
      kind: "attached",
      owned: false,
      url: check.url,
      host: check.host,
      port: check.port,
      pid: check.pid,
      verifiedBy: "fingerprint",
      reason: `${check.url} is served by process ${check.pid}, which runs in ${check.cwd} (this project's repo), and ${print.reason.replace(/^it /, "")}`,
      stop: () => Promise.resolve(),
    };
  }
  return null;
}

/**
 * A probe for `startDevServer`: an address answers only when the server there is this project's
 * (`find` accepts it). A "no" is remembered for a few seconds, so a neighbour's server is not looked
 * up again on every poll.
 */
export function ownedProbe(project: DetectedProject, find: NonNullable<ConnectDeps["find"]>, probe: Probe = httpProbe, forgetMs = 3000): Probe {
  const turnedDown = new Map<string, number>();
  return async (url, o) => {
    const res = await probe(url, o);
    if (!res) return null;
    let origin: URL;
    try {
      origin = new URL(url);
    } catch {
      return null;
    }
    if ((turnedDown.get(origin.host) ?? 0) > Date.now()) return null;
    const host = origin.hostname.replace(/^\[|\]$/g, "");
    const found = await find(project, { ports: [Number(origin.port)], hosts: [host] });
    if (found.server) return res;
    turnedDown.set(origin.host, Date.now() + forgetMs);
    return null;
  };
}

/** A command line for a message: long absolute paths cut to their last part (`node .../.bin/vite` -> `node vite`). */
function shortCommand(command: string): string {
  const short = command
    .split(/\s+/)
    .map((word) => (/^\/(?:[^/\s]+\/){2,}[^/\s]+$/.test(word) ? word.slice(word.lastIndexOf("/") + 1) : word))
    .join(" ");
  return short.length > 100 ? `${short.slice(0, 99)}…` : short;
}

/** Decide how the dev server for `cwd` is reached. Nothing is probed or started until `connect()`. */
export function planDevServer(opts: ConnectOptions): DevServerPlan {
  const { out } = opts;
  const project = (opts.detect ?? ((dir) => detectProject(dir, nodeDetectFs)))(opts.cwd);
  const none = () => Promise.resolve();

  if (opts.url) {
    const url = opts.url;
    return {
      project,
      connect: async () => {
        out(`Attaching to dev server at ${url}\n`);
        return { url, how: "url", stop: none };
      },
    };
  }
  if (project.framework === "unknown" && !opts.run) throw new ConnectError(opts.cannotStart ?? unknownProjectMessage(project));

  const connect = async (again?: number): Promise<ConnectedDevServer> => {
    const find = opts.find ?? findRunningDevServer;
    const look = async () => {
      const found = await find(project, opts.fs ? { fs: opts.fs } : {});
      return { found, running: found.server ?? (await findServerStartedAbove(project, found, opts)) };
    };
    const attach = (running: AttachedDevServer): ConnectedDevServer => {
      const url = normalise(running.url);
      // Say which server: with several on this machine, the port alone does not tell (#1569).
      const whose = running.pid !== null ? `process ${running.pid}, ` : "";
      out(`Attaching to your dev server at ${url} (${whose}already running, so Inspa leaves it running when it stops)\n`);
      return { url, how: "attached", stop: none };
    };
    let { found, running } = await look();
    if (running) return attach(running);

    // One of this project's dev servers is still starting: wait for it rather than race it for its port (#1569).
    // A folder whose dev server already listens (but could not be confirmed) is not starting one: no wait for it.
    const starting = found.unconfirmed?.length ? [] : await (opts.starting ?? ((p) => findStartingDevServer(p)))(project).catch(() => []);
    if (starting[0]) {
      const waitMs = opts.startingWaitMs ?? STARTING_WAIT_MS;
      const alive = opts.alive ?? processAlive;
      const first = starting[0];
      out(`Waiting for the dev server that is starting in this folder (process ${first.pid}: ${first.command.slice(0, 80)})...\n`);
      const end = Date.now() + waitMs;
      while (Date.now() < end && starting.some((s) => alive(s.pid))) {
        await new Promise((r) => setTimeout(r, opts.pollMs ?? 500));
        ({ found, running } = await look());
        if (running) return attach(running);
      }
      out(
        starting.some((s) => alive(s.pid))
          ? `It did not answer within ${Math.round(waitMs / 1000)}s, so Inspa starts its own.\n`
          : `It stopped before it answered; Inspa starts its own.\n`,
      );
    } else {
      // A server holds a usual port and has not answered yet (Next compiling its first page, #1617): wait for its
      // first answer instead of starting a second server of the same app beside it.
      const silent = await (opts.silent ?? ((p, f) => findSilentListeners(p, f)))(project, found).catch((): SilentListener[] => []);
      if (silent.length) {
        const waitMs = opts.startingWaitMs ?? STARTING_WAIT_MS;
        const held = (opts.hold ?? ((urls, ms) => holdRequests(urls, ms)))(
          silent.flatMap((s) => s.urls),
          waitMs,
        );
        const outcome = held.outcome.catch((): AnswerOutcome => "closed");
        // Nobody listening refuses at once, and so does HTTPS: only an address that keeps the request is waited for, and named.
        let grace: ReturnType<typeof setTimeout> | undefined;
        const early = await Promise.race([outcome, new Promise<null>((r) => (grace = setTimeout(() => r(null), opts.silentGraceMs ?? 300)))]);
        clearTimeout(grace);
        if (early === null) {
          const url = held.pending()[0];
          const who = silent.find((s) => url !== undefined && s.urls.includes(url)) ?? silent[0]!;
          const at = normalise(url ?? who.urls[0] ?? `http://localhost:${who.port}`);
          out(
            who.pid !== null
              ? `Waiting for the dev server in this folder to answer at ${at} (process ${who.pid} listens there and has not answered yet; a first page can take a while to compile)...\n`
              : `Waiting for the server at ${at} to answer (it took the request and has not answered yet; a dev server can take a while to compile its first page)...\n`,
          );
        }
        const how = early ?? (await outcome);
        if (how === "answered") {
          ({ found, running } = await look());
          if (running) return attach(running);
        } else if (early === null) {
          out(
            how === "timeout"
              ? `It did not answer within ${Math.round(waitMs / 1000)}s, so Inspa starts its own.\n`
              : `It closed the connection without answering; Inspa starts its own.\n`,
          );
        }
      }
    }

    // A server on the expected port that is another app's: say so, or a second server looks like a bug.
    const turnedDown = found.checked.filter((c) => c.verdict === "other-project" || c.verdict === "inspa");
    if (turnedDown[0]) out(`Not using ${turnedDown[0].reason}.\n`);
    // Without a dev script of its own, the project is started the way its workspace says (an Nx target), or not at all.
    const run = project.devScript ? undefined : opts.run;
    if (!project.devScript && !run && opts.cannotStart) throw new ConnectError(opts.cannotStart);
    if (project.devScript) {
      const { command, args } = devCommand(project.packageManager, project.devScript.name);
      out(`Starting your dev server (${[command, ...args].join(" ")})...\n`);
    } else if (run) {
      out(`Starting your dev server (${run.label}, in ${run.cwd})...\n`);
    }
    // A CRA with no port of its own gets a free one (see step 4 in the header, #1690), and only that port is watched.
    const ownPort =
      again ?? (!run && project.framework === "cra" && project.portSource === "default" && !process.env.PORT ? await (opts.freePort ?? getFreePort)() : null);
    let started: StartedDevServer;
    try {
      started = await (opts.start ?? startDevServer)(project, {
        ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
        ...(ownPort !== null ? { env: { PORT: String(ownPort) }, ports: [ownPort] } : {}),
        ...(again !== undefined && !run ? { args: portArgs(project, String(again), opts.fs ?? nodeDetectFs) } : {}),
        probe: ownedProbe(project, find, opts.probe),
        ...(run ? { run: { command: run.command, args: run.args, cwd: run.cwd } } : {}),
      });
    } catch (e) {
      const message = (e as Error).message;
      const noScript = (e as { code?: unknown }).code === "no-script";
      // What happened, why, and the fix, before any raw output (#1447).
      if (e instanceof DevServerStartError && !noScript) {
        const failure = explainStartFailure(e, project, opts.files);
        throw new ConnectError(formatStartFailure(failure), failure);
      }
      throw new ConnectError(noScript ? `${message}\nAdd one, or ${PASS_URL_HINT}: inspa --url http://localhost:${project.port ?? 3000}` : message);
    }
    const url = normalise(started.url);
    out(`Dev server running at ${url}\n`);
    // A dev server of this folder that could not be confirmed (#1569): say so once, with how to use it instead.
    for (const other of found.unconfirmed ?? []) {
      const command = await (opts.commandOf ?? ((pid) => commandOf(pid)))(other.pid).catch(() => null);
      if (!command || !looksLikeDevServer(command, project)) continue;
      const shown = normalise(other.url);
      out(
        `Note: a dev server of this folder is already running at ${shown} (process ${other.pid}: ${shortCommand(command)}), ` +
          `but Inspa could not confirm it serves this folder (${other.why}), so it started its own at ${url}.\n` +
          `To use that one instead, stop Inspa and run: inspa --url ${shown}\n`,
      );
      break;
    }
    return { url, how: "started", started, stop: () => started.stop() };
  };
  return { project, connect };
}
