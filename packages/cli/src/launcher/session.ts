/**
 * Project sessions of the desktop launcher (#1464): one `inspa` child process per opened project.
 *
 * `open(path, url?)` runs the ordinary CLI (`inspa canvas --port 0 --no-open [--url <url>]`) as a child process in the project folder and resolves
 * with the editor URL the child prints. Opening a folder that is already open answers with the running
 * session; a session whose process has exited is forgotten, so the next open starts it again.
 *
 * Reopening with another address (#851): when an open names a `url` the running session was not started
 * with, or a `ca` it was not started with, the session is stopped and started again with the new ones, so a
 * retry that adds a company CA after a TLS failure gets a working session instead of the broken one. An open
 * with no `url` (Home, recents, after `devserver/session`) finds whatever is running. Opens and stops of one
 * folder run one after the other, so two opens that race never start two children for it.
 *
 * Stopping is by process tree. The child leads its own process group and its dev server leads another
 * (devserver.ts), so `stop` first lists the child's descendants, sends SIGTERM to the child's group (the
 * CLI then stops its dev server itself), and after `killTimeoutMs` sends SIGKILL to the group and to every
 * descendant still alive. On Windows it is `taskkill /T /F`. If the launcher process itself exits without
 * `closeAll()`, an `exit` hook still signals every child's group.
 *
 * Errors a person can act on are `OpenError`s with an HTTP status: 422 when the folder can't be opened
 * (missing, not a folder, no vite/next config), 500 when the child failed to start (its own message).
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readCaFile } from "../app-proxy.js";
import { LOOKED_FOR } from "../attach/connect.js";
import { detectProject, nodeDetectFs, type ProjectFramework } from "../detect/index.js";
import { isStaticProject } from "../static/project.js";
import { resolveApp } from "../workspace/pick.js";
import { LIFELINE_IMPORT, recordGroup } from "./owned.js";
import { HOME_URL_ENV } from "./reach.js";

export interface ProjectSession {
  /** The project folder (real path): the key of the session. */
  root: string;
  /** Where this project's Inspa editor is served. */
  editorUrl: string;
  pid: number;
}

export interface SessionCommand {
  cmd: string;
  args: string[];
}

/** The project `inspa` was run in, with what was typed after it. */
export interface LaunchProject {
  /** Its folder's real path. */
  root: string;
  /** `inspa canvas` options, e.g. `["--no-proxy"]`. */
  args: string[];
  url?: string;
  ca?: string;
}

export interface ProjectSessionsOptions {
  project?: LaunchProject;
  /** Where Home is, for the editors' Home button. */
  homeUrl?: () => string;
  /** The process to run for a project (tests pass a fixture script). Default: this CLI's own bin. */
  command?: (root: string, url?: string, ca?: string) => SessionCommand;
  /** How long a child may take to print its editor URL (it starts the dev server first). Default 120s. */
  startTimeoutMs?: number;
  /** How long a stopping child gets after SIGTERM before its tree is killed. Default 10s. */
  killTimeoutMs?: number;
}

export interface ProjectSessions {
  /**
   * Start (or return) the session for a project folder. Rejects with {@link OpenError}. `ca` (#851) is an absolute
   * path to a company CA's certificate for an https `url`, checked first with {@link checkSessionCa}; it is passed
   * to the child as `--ca`. A folder that is already open answers its running session when the open names no `url`,
   * or the same `url` and no other `ca`; an open that names another `url` or `ca` stops it and starts it again with
   * those (a caller still waiting on the old start gets an {@link OpenError} 409 saying so).
   */
  open(folder: string, url?: string, ca?: string): Promise<ProjectSession>;
  /** The sessions that are up. */
  list(): ProjectSession[];
  /** Stop one project's session and everything it started. False when it wasn't open. */
  stop(folder: string): Promise<boolean>;
  /** Stop every session and everything they started. */
  closeAll(): Promise<void>;
}

/** A failed open, with the HTTP status the launcher answers. */
export class OpenError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "OpenError";
  }
}

const isWindows = process.platform === "win32";
const READY = /Inspa is running at (https?:\/\/\S+)/;
const TAIL_CHARS = 4000;

/**
 * `--app <root>` when the CLI, started in `root`, would otherwise ask which app (#1608): `root` is the top of a
 * workspace with several apps and is an app itself. The launcher has already been told this folder is the one
 * (routes/open.ts, the page's "Choose an app"), and the child has no terminal to ask on: it must never need to.
 * Empty for every other folder, where the CLI opens the folder it is started in.
 */
export function chosenAppArgs(root: string): string[] {
  try {
    const resolved = resolveApp({ cwd: root });
    if (resolved.kind === "choose" && resolved.apps.some((a) => path.resolve(a.dir) === path.resolve(root))) return ["--app", root];
  } catch {
    /* the child says what is wrong with the folder */
  }
  return [];
}

/**
 * `node --import <lifeline> <cli>/bin/inspa.js canvas --port 0 --no-open [--url <url> [--ca <file>]] [--app <root>]`: bin/
 * sits two levels up from src/launcher and dist/launcher alike. The lifeline (owned.ts) stops the session when the
 * launcher dies. `--ca` only goes with a `--url` (the CLI refuses it otherwise; {@link checkSessionCa} says so first).
 */
export function defaultSessionCommand(root: string, url?: string, ca?: string): SessionCommand {
  const bin = fileURLToPath(new URL("../../bin/inspa.js", import.meta.url));
  const target = url ? ["--url", url, ...(ca ? ["--ca", ca] : [])] : [];
  return { cmd: process.execPath, args: ["--import", LIFELINE_IMPORT, bin, "canvas", "--port", "0", "--no-open", ...target, ...chosenAppArgs(root)] };
}

/**
 * A staging CA for a session (#851): `ca` from a request, checked before anything starts so the person gets a plain
 * answer instead of a child that dies on `--ca`. Undefined when none was sent. 400 for a malformed one (not a full
 * path, or no https `url` for it to apply to), 422 for a file that is not there or is not a certificate. A CA's
 * certificate is public: the file stays where it is, only its path travels.
 */
export function checkSessionCa(ca: unknown, url: string | undefined): string | undefined {
  if (ca === undefined || ca === null || ca === "") return undefined;
  if (typeof ca !== "string" || !path.isAbsolute(ca)) {
    throw new OpenError(400, '"ca" must be the full path of the CA\'s certificate file, starting from the root of the disk.');
  }
  if (!url || !/^https:/i.test(url)) {
    throw new OpenError(400, '"ca" only applies to an https:// preview or staging address: send it with that "url".');
  }
  try {
    readCaFile(ca);
  } catch (e) {
    throw new OpenError(422, (e as Error).message.replace("--ca file", "CA file"));
  }
  return ca;
}

/**
 * What the app in an openable folder is (#1388): `detectProject`'s framework (vite, next, react-router, remix, astro,
 * cra, webpack), "html" for a static site, or "unknown" for a folder opened on a running `url` (the CLI's `--url`).
 */
export type OpenableFramework = Exclude<ProjectFramework, "unknown"> | "html" | "unknown";

/** The verdict of {@link checkProjectFolder}: the folder's real path and what is in it. */
export function projectFramework(root: string): OpenableFramework {
  const framework = detectProject(root, nodeDetectFs).framework;
  if (framework !== "unknown") return framework;
  return isStaticProject(root) ? "html" : "unknown";
}

/**
 * The folder to open, or an OpenError(422) saying in plain words why it can't be. A folder is an app when the CLI's
 * `detectProject` places it (so CRA, webpack and a Vite app with no vite.config open, #1388) or it has an index.html.
 * Any other folder opens only on a running `url` (the CLI's `--url`); without one the 422 is the CLI's what/why/fix
 * text and carries `askUrl: true`, so the launcher can ask for the address the app runs on.
 */
export function checkProjectFolder(folder: string, opts: { url?: string } = {}): string {
  if (!existsSync(folder)) throw new OpenError(422, `There is no folder at ${folder}.`);
  if (!statSync(folder).isDirectory()) throw new OpenError(422, `${folder} is a file, not a folder. Choose the project's folder.`);
  const root = realpathSync(folder);
  if (opts.url || projectFramework(root) !== "unknown") return root;
  const reason = detectProject(root, nodeDetectFs).reason;
  throw Object.assign(
    new OpenError(
      422,
      `${folder} doesn't look like an app Inspa can open: Inspa can't tell what kind of app is in it${reason ? ` (${reason})` : ""}. ` +
        `It looked for ${LOOKED_FOR}, or an index.html. ` +
        "Choose your app's folder, or start your dev server yourself and enter the address it runs on.",
    ),
    { askUrl: true as const },
  );
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function signal(pid: number, sig: NodeJS.Signals): void {
  try {
    process.kill(pid, sig);
  } catch {
    /* already gone */
  }
}

/** Every descendant of `pid` (children, their children, ...), from one `ps` listing. Empty on Windows. */
export function descendants(pid: number): number[] {
  if (isWindows) return [];
  const ps = spawnSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" });
  const children = new Map<number, number[]>();
  for (const line of (ps.stdout ?? "").split("\n")) {
    const [p, pp] = line.trim().split(/\s+/).map(Number);
    if (!p || !pp) continue;
    children.set(pp, [...(children.get(pp) ?? []), p]);
  }
  const out: number[] = [];
  const todo = [pid];
  while (todo.length) {
    for (const c of children.get(todo.pop()!) ?? []) {
      out.push(c);
      todo.push(c);
    }
  }
  return out;
}

const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

async function waitUntil(done: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() >= end) return false;
    await sleep(25);
  }
  return true;
}

/** Stop `child` and its whole process tree; resolves when none of it is left (or it was SIGKILLed). */
export async function stopTree(child: ChildProcess, killTimeoutMs: number): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return;
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  if (isWindows) {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    await waitUntil(exited, killTimeoutMs);
    return;
  }
  // Listed before the signal: once the child is gone its orphans can't be found through it.
  const tree = descendants(pid);
  const gone = () => exited() && !tree.some(alive);
  signal(-pid, "SIGTERM");
  if (exited()) for (const p of tree) signal(p, "SIGTERM");
  if (await waitUntil(gone, killTimeoutMs)) return;
  signal(-pid, "SIGKILL");
  for (const p of tree) signal(p, "SIGKILL");
  await waitUntil(gone, 2000);
}

interface Entry {
  child: ChildProcess;
  ready: Promise<ProjectSession>;
  session?: ProjectSession;
  /** What it was started with (#851): an open that names others restarts it. */
  url?: string;
  ca?: string;
  /** Why it is being stopped, when that is not a plain stop: what a caller still waiting on its start is told. */
  replaced?: string;
}

/** A `url` in one spelling, so `https://a.test` and `https://a.test/` are the same address. */
function sameAddress(a: string | undefined, b: string | undefined): boolean {
  const norm = (u: string | undefined) => {
    if (u === undefined) return undefined;
    try {
      return new URL(u).href;
    } catch {
      return u;
    }
  };
  return norm(a) === norm(b);
}

/**
 * Whether a running session answers an open for `url` and `ca` (#851). No `url`: yes, whatever it runs (the documented
 * "a later open finds that session"). A `url`: only the one it was started with, and a `ca` only the one it trusts. An
 * open that sends the same `url` without a `ca` keeps a session that has one: dropping a CA never fixes anything.
 */
export function sessionAnswers(running: { url?: string; ca?: string }, url?: string, ca?: string): boolean {
  if (url === undefined) return true;
  if (!sameAddress(running.url, url)) return false;
  return ca === undefined || (running.ca !== undefined && path.resolve(running.ca) === path.resolve(ca));
}

export function createProjectSessions(opts: ProjectSessionsOptions = {}): ProjectSessions {
  const command = opts.command ?? defaultSessionCommand;
  const startTimeoutMs = opts.startTimeoutMs ?? 120_000;
  const killTimeoutMs = opts.killTimeoutMs ?? 10_000;
  const entries = new Map<string, Entry>();
  let closed = false;

  // Last resort when the launcher exits without closeAll(): synchronous, so only a signal.
  const onExit = () => {
    for (const { child } of entries.values()) {
      if (child.pid === undefined) continue;
      if (isWindows) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      else signal(-child.pid, "SIGTERM");
    }
  };
  process.once("exit", onExit);

  function startEntry(root: string, url?: string, ca?: string): Entry {
    const { cmd, args: base } = command(root, url, ca);
    const args = root === opts.project?.root ? [...base, ...opts.project.args] : base;
    // stdin is a pipe only this process holds: its end-of-file is the session's lifeline (owned.ts).
    const after = Date.now();
    const child = spawn(cmd, args, {
      cwd: root,
      detached: !isWindows,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      ...(opts.homeUrl ? { env: { ...process.env, [HOME_URL_ENV]: opts.homeUrl() } } : {}),
    });
    recordGroup(child, after, "project session");
    child.stdin?.on("error", () => undefined);
    let stdout = "";
    let stderr = "";
    const entry: Entry = {
      child,
      url,
      ca,
      ready: new Promise<ProjectSession>((ok, fail) => {
        let settled = false;
        const settle = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fn();
        };
        const failed = (message: string) => {
          if (entries.get(root) === entry) entries.delete(root);
          settle(() => fail(new OpenError(500, message)));
        };
        const timer = setTimeout(() => {
          failed(`The project in ${root} did not start within ${Math.round(startTimeoutMs / 1000)} seconds.`);
          void stopTree(child, killTimeoutMs);
        }, startTimeoutMs);
        // The pipes are read for the child's whole life (an unread pipe would block it); only the tail is kept.
        child.stdout!.on("data", (chunk: Buffer) => {
          stdout = (stdout + chunk.toString("utf8")).slice(-TAIL_CHARS);
          const found = settled ? null : READY.exec(stdout);
          if (found) {
            entry.session = { root, editorUrl: found[1]!, pid: child.pid! };
            settle(() => ok(entry.session!));
          }
        });
        child.stderr!.on("data", (chunk: Buffer) => {
          stderr = (stderr + chunk.toString("utf8")).slice(-TAIL_CHARS);
        });
        child.once("error", (e) => failed(`Could not start Inspa for ${root}: ${e.message}`));
        child.once("exit", (code) => {
          // Also after it was ready: a session that died is forgotten, so the next open starts it again.
          if (entry.replaced) {
            if (entries.get(root) === entry) entries.delete(root);
            return settle(() => fail(new OpenError(409, entry.replaced!)));
          }
          const said = stderr.trim().replace(/^inspa: /, "") || `it exited with code ${code}`;
          failed(`Could not open ${root}: ${said}`);
        });
      }),
    };
    entry.ready.catch(() => undefined); // open() awaits it; a stop() during start must not be an unhandled rejection
    return entry;
  }

  async function stopEntry(root: string, entry: Entry): Promise<void> {
    await stopTree(entry.child, killTimeoutMs);
    if (entries.get(root) === entry) entries.delete(root);
  }

  // One queue per folder: an open that restarts a session stops the old child before it starts the new one, and an
  // open or stop that comes meanwhile waits its turn instead of seeing (or starting) a half-replaced session.
  const queues = new Map<string, Promise<unknown>>();
  function inTurn<T>(root: string, step: () => Promise<T>): Promise<T> {
    const run = (queues.get(root) ?? Promise.resolve()).then(step);
    const tail = run.catch(() => undefined);
    queues.set(root, tail);
    void tail.then(() => {
      if (queues.get(root) === tail) queues.delete(root);
    });
    return run;
  }

  return {
    async open(folder, url, ca) {
      if (closed) throw new OpenError(503, "The launcher is closing.");
      const own = opts.project;
      if (own && url === undefined && existsSync(folder) && realpathSync(folder) === own.root) ({ url, ca } = own);
      const root = checkProjectFolder(path.resolve(folder), { url });
      const entry = await inTurn(root, async () => {
        if (closed) throw new OpenError(503, "The launcher is closing.");
        const running = entries.get(root);
        if (running && sessionAnswers(running, url, ca)) return running;
        if (running) {
          running.replaced = `${root} was opened again with ${url}${ca ? ` and the CA ${ca}` : ""}, so Inspa restarted its session.`;
          await stopEntry(root, running);
        }
        if (closed) throw new OpenError(503, "The launcher is closing.");
        const started = startEntry(root, url, ca);
        entries.set(root, started);
        return started;
      });
      return entry.ready;
    },
    list: () => [...entries.values()].flatMap((e) => (e.session ? [e.session] : [])),
    async stop(folder) {
      const resolved = path.resolve(folder);
      const root = existsSync(resolved) ? realpathSync(resolved) : resolved;
      return inTurn(root, async () => {
        const entry = entries.get(root);
        if (!entry) return false;
        await stopEntry(root, entry);
        return true;
      });
    },
    async closeAll() {
      closed = true;
      await Promise.all([...entries].map(([root, entry]) => stopEntry(root, entry)));
      process.off("exit", onExit);
    },
  };
}
