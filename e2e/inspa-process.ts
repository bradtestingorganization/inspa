// The Playwright-free half of the e2e helpers: the demo copy, the `inspa` process and cleanup that works on every
// OS. helpers.ts re-exports all of it. It imports nothing from @playwright/test, so specs that run under another
// Playwright install (Inspa Cloud's e2e, which lives outside product/) can import it without loading a second copy.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

export const product = fileURLToPath(new URL("..", import.meta.url));
export const demo = join(product, "examples", "ledgerly");
/** The CLI the specs start: this checkout's, or another build's (`INSPA_CLI_BIN`, such as the desktop app's packed one). */
export const cliBin = process.env.INSPA_CLI_BIN || join(product, "packages", "cli", "bin", "inspa.js");
export const isWindows = process.platform === "win32";
const SKIP = new Set(["node_modules", "dist", ".inspa"]);

/** Run git in `cwd` with a fixed identity; throws on failure, returns trimmed stdout. */
export function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.com", ...args], {
    cwd,
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${r.stderr}`);
  return r.stdout.trim();
}

/**
 * Copy examples/ledgerly (or `source`, e.g. e2e/fixtures/react-router-app) to examples/<prefix><random>/ (gitignored, so node_modules resolution
 * keeps working) and make it its own git repo on `main` with a baseline commit, so edits and
 * variants have something to diff and branch from.
 */
export function makeDemoCopy(prefix: string, source: string = demo): string {
  const dir = mkdtempSync(join(product, "examples", prefix));
  cpSync(source, dir, { recursive: true, filter: (src) => !SKIP.has(basename(src)) });
  git(dir, "init", "-q", "-b", "main");
  // A design is a fresh checkout: without this Windows gives its files other line ends than the copy has.
  git(dir, "config", "core.autocrlf", "false");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
  return dir;
}

/** Where the editor's changes to `repo` are: the design opened last has its own folder. Before the first one, `repo`. */
export function designDir(repo: string): string {
  const designs = join(repo, ".inspa", "worktrees", "designs");
  if (!existsSync(designs)) return repo;
  const [last] = readdirSync(designs)
    .map((d) => join(designs, d))
    // One still being made has no session yet, and maybe not all its files.
    .filter((d) => existsSync(join(d, ".inspa", "sessions")))
    .sort((a, b) => statSync(b).ctimeMs - statSync(a).ctimeMs);
  return last ?? repo;
}

/** Makes a design and opens it: Inspa's address, which now answers for that design. For specs that call the API, where the original app has nothing to undo or hand off. */
export async function openDesign(url: string, name = "E2e design"): Promise<string> {
  const post = async (path: string, body: object) => {
    const r = await fetch(new URL(path, url), {
      method: "POST",
      headers: { "content-type": "application/json", origin: new URL(url).origin },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
    return (await r.json()) as { design: { slug: string } };
  };
  const { design } = await post("/api/designs", { name });
  await post("/api/designs/open", { slug: design.slug });
  return url;
}

/** The canvas every project had before the first run laid it out from routes (#1374): `/` at Desktop. */
export const ONE_SCREEN_WORKSPACE = { schemaVersion: 1, screens: [{ id: "s1", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] };

/**
 * Give a demo copy a saved canvas (`.inspa/workspace.json`) before `inspa` starts. A project
 * without one is laid out from its routes on the first run (#1374, covered by
 * canvas-first-run.spec.ts); a spec that is about something else starts from one `/` screen, or
 * passes the layout it needs. The scratch dir gets the same self-ignoring `.gitignore` `inspa`
 * writes, so the copy's `git status` stays clean.
 */
export function seedWorkspace(dir: string, workspace: object = ONE_SCREEN_WORKSPACE): void {
  const scratch = join(dir, ".inspa");
  mkdirSync(scratch, { recursive: true });
  writeFileSync(join(scratch, ".gitignore"), "# Inspa scratch state (worktrees, locks, screenshots). Never committed.\n*\n");
  writeFileSync(join(scratch, "workspace.json"), `${JSON.stringify(workspace, null, 2)}\n`);
}

export interface Inspa {
  child: ChildProcess;
  url: string;
  /** Everything it printed so far. */
  log: () => string;
}

export interface StartOptions {
  /**
   * Keep `inspa`'s screenshot browser on (#977). By default the e2e `inspa` starts with
   * INSPA_SKIP_BROWSER_CHECK=1: no headless browser launch at startup, and no before/after
   * screenshots of every edit step (the shots need the browser to be found first; see
   * packages/core/src/session/shots.ts). Those shots were about 40% of an Inspector spec's time
   * on a loaded 2-core runner, and most specs never look at them. Pass `screenshots: true` in a
   * spec that checks shots, the compare views, option shots or a handoff's screenshots, or
   * that runs the whole loop (edit-loop, full-loop, session-handoff, ...). Handoffs, canvas
   * shots and image export still find the browser themselves when they need it.
   */
  screenshots?: boolean;
  /** More command line arguments, e.g. `["--url", "http://127.0.0.1:5199", "--proxy"]` to attach to a dev server of the spec's own. */
  args?: string[];
}

/** Start `inspa --no-open --port 0` in `cwd` and wait for its URL. */
export function startInspa(cwd: string, env: NodeJS.ProcessEnv = {}, opts: StartOptions = {}): Promise<Inspa> {
  let log = "";
  const child = spawn(process.execPath, [cliBin, "canvas", "--no-open", "--port", "0", ...(opts.args ?? [])], {
    cwd,
    env: {
      ...process.env,
      INSPA_AGENT: "fake",
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      INSPA_SKIP_BROWSER_CHECK: opts.screenshots ? "0" : "1",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
    // Own process group on POSIX so the fallback SIGKILL reaches npm and vite too.
    detached: !isWindows,
    windowsHide: true,
  });
  return new Promise<Inspa>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`inspa did not start in 90s:\n${log}`)), 90_000);
    const onData = (buf: Buffer) => {
      log += buf.toString();
      const m = /Inspa is running at (http:\/\/\S+)/.exec(log);
      if (m) {
        clearTimeout(timer);
        resolve({ child, url: m[1]!, log: () => log });
      }
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`inspa exited (code ${code}) before starting:\n${log}`));
    });
  });
}

export interface KillTreeOptions {
  /** How long `child` gets after SIGTERM before its process group is SIGKILLed. Default 5 s. */
  graceMs?: number;
  /**
   * Also wait for every process `child` had started when it was signalled, including the ones that lead process
   * groups of their own (a detached child is out of reach of the group SIGKILL, and once `child` is gone it is
   * reparented and can no longer be found through it). Resolves when none of them runs any more; one still running
   * `descendantsMs` (default 20 s) after `child` exited is SIGKILLed with its group. POSIX only: on Windows
   * `taskkill /T /F` already takes the whole tree.
   */
  descendants?: boolean;
  descendantsMs?: number;
}

/** Every descendant of `pid` (children, their children, ...), from one `ps` listing. Empty on Windows. */
export function descendantsOf(pid: number): number[] {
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

/** The ones of `pids` that still run. A zombie (exited, not yet reaped) does not count. POSIX only. */
export function runningOf(pids: readonly number[]): number[] {
  if (isWindows || pids.length === 0) return [];
  const ps = spawnSync("ps", ["-o", "pid=,stat=", "-p", pids.join(",")], { encoding: "utf8" });
  return (ps.stdout ?? "")
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(([p, stat]) => p && stat && !stat.startsWith("Z"))
    .map(([p]) => Number(p));
}

function kill(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    /* gone */
  }
}

/** Resolve once none of `pids` runs; SIGKILL (with their groups) the ones still running after `ms`. */
async function waitForGone(pids: readonly number[], ms: number): Promise<void> {
  const end = Date.now() + ms;
  let left = runningOf(pids);
  while (left.length && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 100));
    left = runningOf(left);
  }
  if (!left.length) return;
  for (const pid of left) {
    kill(-pid, "SIGKILL");
    kill(pid, "SIGKILL");
  }
  const after = Date.now() + 2000;
  while (runningOf(left).length && Date.now() < after) await new Promise((r) => setTimeout(r, 100));
}

/** Kill `child` and everything it spawned (npm → vite). */
export async function killTree(child: ChildProcess, opts: KillTreeOptions = {}): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  // Listed before the signal: once `child` is gone its orphans can't be found through it.
  const tree = opts.descendants ? descendantsOf(child.pid) : [];
  await signalTree(child, opts.graceMs ?? 5000);
  if (tree.length) await waitForGone(tree, opts.descendantsMs ?? 20_000);
}

function signalTree(child: ChildProcess, graceMs: number): Promise<void> {
  return new Promise((resolve) => {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return resolve();
    const force = setTimeout(() => {
      if (isWindows) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      else {
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {
          /* gone */
        }
      }
    }, graceMs);
    child.once("exit", () => {
      clearTimeout(force);
      resolve();
    });
    if (isWindows) {
      // No SIGINT on Windows: kill the whole tree (inspa, npm, vite) at once.
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      // SIGTERM lets `inspa` stop its dev servers and worktrees itself (the real Ctrl+C path).
      child.kill("SIGTERM");
    }
  });
}

/** rm -rf with retries: Windows can keep files locked for a moment after the processes exit. */
export async function removeDir(dir: string): Promise<void> {
  for (let i = 0; i < 10; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      if (!existsSync(dir)) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

/** True when something still answers HTTP at `url`. */
export async function isUp(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

/** The app iframe's selector on the Inspa page. */
export const APP_FRAME = 'iframe[title="Your app"]';
