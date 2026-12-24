/**
 * List the designer's GitHub repositories and clone one, with progress in plain words (#1471).
 * The designer never sees a git command. The routes are routes/repos.ts; the screen is #1472.
 *
 * ## Interface
 * - `listRepos({ api, token, root, q?, page?, perPage? })` resolves `{ repos, page, hasMore }`: every
 *   repository the token can read (the designer's own, private ones, the ones of their organisations
 *   and the ones shared with them), most recently pushed first. Each {@link Repo} says whether it is
 *   already on this computer (`cloned`) and where it is or would be (`path`). `q` keeps the
 *   repositories whose `owner/name` contains every word of it. GitHub's own search cannot be asked
 *   for "everything I can read", so a search reads the designer's list (at most {@link SEARCH_SCAN_LIMIT}
 *   repositories, newest first) and filters it here.
 * - `findCloneUrl({ api, token, fullName })` asks GitHub for the repository and resolves the address to
 *   clone from. The token is only ever sent to that address when it is on GitHub's own host (or, with
 *   `INSPA_GITHUB_API` set, the host of that API).
 * - `resolveDestination({ fullName, root, dir? })` works out and checks the folder: `<root>/<owner>/<repo>`,
 *   or `dir` when the caller chose one. It resolves `{ dest, state }` where `state` is `new`, `empty` or
 *   `cloned` (this repository is already there: open it, don't clone).
 * - `cloneRepo({ fullName, url, dest, token })` starts `git clone` and returns a {@link CloneRun} at once.
 *   Iterate it (`for await`) or use `onStep` for {@link CloneStep}s; `result` resolves when it ended and
 *   never rejects; `cancel()` stops git and removes everything it wrote.
 * - `projectsRoot(env)` is where projects go: `INSPA_PROJECTS_DIR`, else `~/Inspa`.
 *
 * ## Progress
 * git's own progress output, read as it is printed, becomes four phases: `counting` ("Looking at what
 * is in the project"), `receiving` ("Downloading 42%", with `percent`), `resolving` ("Unpacking") and
 * `checking-out` ("Putting the files in place"), then `done` ("Done", with `path`) or `failed` (with
 * `error`, a {@link CloneErrorCode}, and `message` in plain words). A phase never goes backwards and a
 * step is made only when the text changes, so a clone is at most a few hundred steps.
 *
 * ## Where the token goes, and where it never goes
 * git gets the token through `GIT_ASKPASS` only: a small script (no secret in it) that answers git's
 * two questions from the environment of that one git process, and only when git asks for the host being
 * cloned from. So the token is not in the clone URL, not in `.git/config` (the remote is the plain
 * https address), not in the arguments of any process, and the credential helpers are switched off for
 * this command so no keychain stores it. Nothing here logs; every step and every error is fixed text,
 * and the output kept for a Details view (`result.log`) has the token blanked.
 *
 * ## The folder
 * A destination must be inside the projects folder or the designer's home folder (after following
 * links), with no `..` and no hidden folder on the way, and its nearest existing parent must be
 * writable. A folder that already holds this repository is opened, never overwritten; one that holds
 * anything else is refused; an empty one is used. git clones into a hidden folder next to the
 * destination that is renamed when the clone is complete, so a clone that is cancelled, fails or is
 * killed never leaves a half project where a project is expected.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { configDir, type Env } from "../config-dir.js";
import { recordGroup } from "./owned.js";

const isWindows = process.platform === "win32";

// ---------------------------------------------------------------- errors

export type CloneErrorCode =
  | "signed-out"
  | "bad-name"
  | "bad-folder"
  | "folder-taken"
  | "no-access"
  | "offline"
  | "rate-limited"
  | "disk-full"
  | "no-permission"
  | "git-missing"
  | "timeout"
  | "cancelled"
  | "failed";

/** Plain words for every way listing or cloning can go wrong. Shown to a designer as is. */
export const CLONE_MESSAGES: Readonly<Record<CloneErrorCode, string>> = {
  "signed-out": "Sign in with GitHub first. If you were signed in, GitHub no longer accepts that sign-in: sign in again.",
  "bad-name": "That is not a project name GitHub uses. It should look like owner/project.",
  "bad-folder": "Inspa can't put a project in that folder. Choose a folder inside your home folder.",
  "folder-taken": "There is already a folder with that name and something else is in it. Move or rename it, then try again.",
  "no-access": "GitHub says you can't open this project. Ask its owner for access, or check that you signed in with the right account.",
  offline: "Can't reach GitHub. Check your internet connection and try again.",
  "rate-limited": "GitHub is asking Inspa to slow down. Wait a few minutes and try again.",
  "disk-full": "There is not enough free space on this computer for the project. Free up some space and try again.",
  "no-permission": "This computer won't let Inspa write to that folder. Choose another folder and try again.",
  "git-missing": "Git is not installed on this computer, and Inspa needs it to download a project.",
  timeout: "The download stopped responding. Check your internet connection and try again.",
  cancelled: "The download was stopped. Nothing was kept.",
  failed: "The project could not be downloaded. Try again, and if it keeps happening, show the details to a developer on the team.",
};

const STATUS: Readonly<Record<CloneErrorCode, number>> = {
  "signed-out": 401,
  "bad-name": 400,
  "bad-folder": 400,
  "folder-taken": 409,
  "no-access": 403,
  offline: 502,
  "rate-limited": 429,
  "disk-full": 507,
  "no-permission": 403,
  "git-missing": 500,
  timeout: 504,
  cancelled: 499,
  failed: 500,
};

/** A refusal with an HTTP status, so a launcher route can answer with it. The message is plain words. */
export class CloneError extends Error {
  readonly status: number;
  constructor(
    readonly code: CloneErrorCode,
    message: string = CLONE_MESSAGES[code],
  ) {
    super(message);
    this.name = "CloneError";
    this.status = STATUS[code];
  }
}

// ---------------------------------------------------------------- names and folders

/** Where projects go: `INSPA_PROJECTS_DIR`, else `Inspa` in the home folder. */
export function projectsRoot(env: Env = process.env, home: string = homedir()): string {
  const set = env.INSPA_PROJECTS_DIR?.trim();
  return set && path.isAbsolute(set) ? path.resolve(set) : path.join(home, "Inspa");
}

const NAME_PART = /^[A-Za-z0-9_.-]{1,100}$/;

/** `owner/repo` split and checked: two plain names, nothing that could be a path or an option. */
export function parseFullName(fullName: unknown): { owner: string; name: string; fullName: string } {
  const parts = typeof fullName === "string" ? fullName.split("/") : [];
  const [owner, name] = parts;
  const ok = (s: string | undefined): s is string => !!s && NAME_PART.test(s) && !s.startsWith(".") && !s.startsWith("-");
  if (parts.length !== 2 || !ok(owner) || !ok(name)) throw new CloneError("bad-name");
  return { owner, name, fullName: `${owner}/${name}` };
}

/** `p` with every link followed, for the part of it that exists. */
function realish(p: string): string {
  const tail: string[] = [];
  for (let d = p; ; d = path.dirname(d)) {
    try {
      return path.join(realpathSync(d), ...tail);
    } catch {
      if (path.dirname(d) === d) return p;
      tail.unshift(path.basename(d));
    }
  }
}

const inside = (child: string, parent: string) => {
  const rel = path.relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/** The address `origin` points at in a cloned folder, or null. Read from the file: no git needed. */
function originOf(dir: string): string | null {
  try {
    const config = readFileSync(path.join(dir, ".git", "config"), "utf8");
    const section = /\[remote "origin"\]([^[]*)/.exec(config)?.[1] ?? "";
    return /^\s*url\s*=\s*(.+?)\s*$/m.exec(section)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Is the folder a clone of `owner/name`? (https or ssh address, with or without `.git`.) */
export function isCloneOf(dir: string, fullName: string): boolean {
  const origin = originOf(dir)
    ?.replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .toLowerCase();
  if (!origin) return false;
  const want = fullName.toLowerCase();
  return origin.endsWith(`/${want}`) || origin.endsWith(`:${want}`);
}

export interface Destination {
  dest: string;
  /** `cloned`: this repository is already there. `empty`: the folder exists with nothing in it. */
  state: "new" | "empty" | "cloned";
}

export interface DestinationOptions {
  fullName: string;
  /** The projects folder ({@link projectsRoot}). */
  root: string;
  /** A folder the caller chose instead of `<root>/<owner>/<repo>`. */
  dir?: unknown;
  home?: string;
}

/** The folder a repository goes to, checked. Throws a {@link CloneError} (`bad-folder`, `folder-taken`, `no-permission`). */
export function resolveDestination(options: DestinationOptions): Destination {
  const { owner, name, fullName } = parseFullName(options.fullName);
  const root = path.resolve(options.root);
  const home = path.resolve(options.home ?? homedir());
  let dest = path.join(root, owner, name);
  if (options.dir !== undefined && options.dir !== null && options.dir !== "") {
    const dir = options.dir;
    if (typeof dir !== "string" || dir.includes("\0") || !path.isAbsolute(dir) || dir.split(/[\\/]/).includes("..")) throw new CloneError("bad-folder");
    dest = path.resolve(dir);
  }
  // Follow links before judging where it is, so a link inside the home folder can't lead out of it.
  const real = realish(dest);
  const base = [realish(root), realish(home)].find((b) => inside(real, b));
  if (!base) throw new CloneError("bad-folder");
  if (
    path
      .relative(base, real)
      .split(path.sep)
      .some((part) => part.startsWith("."))
  )
    throw new CloneError("bad-folder");

  let stat: ReturnType<typeof statSync> | undefined;
  try {
    stat = statSync(dest);
  } catch {
    // not there yet
  }
  if (stat) {
    if (!stat.isDirectory()) throw new CloneError("folder-taken");
    if (isCloneOf(dest, fullName)) return { dest, state: "cloned" };
    let entries: string[];
    try {
      entries = readdirSync(dest);
    } catch {
      throw new CloneError("no-permission");
    }
    if (entries.length > 0) throw new CloneError("folder-taken");
  }
  // The nearest folder that exists is where the first new folder is made: it must be a writable folder.
  let parent = path.dirname(dest);
  while (!existsSync(parent) && path.dirname(parent) !== parent) parent = path.dirname(parent);
  try {
    if (!statSync(parent).isDirectory()) throw new CloneError("bad-folder");
    accessSync(parent, constants.W_OK | constants.X_OK);
  } catch (e) {
    throw e instanceof CloneError ? e : new CloneError("no-permission");
  }
  return { dest, state: stat ? "empty" : "new" };
}

// ---------------------------------------------------------------- GitHub

export interface Repo {
  /** `owner/name`. */
  fullName: string;
  owner: string;
  name: string;
  private: boolean;
  description: string | null;
  /** ISO time of the last push, or null for a repository nothing was pushed to. */
  pushedAt: string | null;
  defaultBranch: string | null;
  /** Already on this computer, in `path`. */
  cloned: boolean;
  /** Where it is, or where a clone would put it. */
  path: string;
}

export interface GithubCall {
  /** The API base (`githubEndpoints().api`), e.g. `https://api.github.com`. */
  api: string;
  token: string;
  fetch?: typeof fetch;
}

export interface ListReposOptions extends GithubCall {
  root: string;
  /** Words that must all be in `owner/name`. */
  q?: string;
  /** From 1. */
  page?: number;
  /** Default 30, at most 100. */
  perPage?: number;
}

export interface RepoList {
  repos: Repo[];
  page: number;
  hasMore: boolean;
}

/** A search reads at most this many of the designer's repositories (newest first). */
export const SEARCH_SCAN_LIMIT = 1000;
const TIMEOUT_MS = 15_000;

/** One GET to GitHub. Throws a {@link CloneError} for everything but a 200 with JSON; never passes GitHub's text on. */
async function github(call: GithubCall, url: string): Promise<{ body: unknown; link: string }> {
  let res: Response;
  try {
    res = await (call.fetch ?? fetch)(url, {
      headers: { accept: "application/vnd.github+json", authorization: `Bearer ${call.token}`, "user-agent": "inspa", "x-github-api-version": "2022-11-28" },
      redirect: "error", // a redirect must not carry the token somewhere else
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new CloneError("offline");
  }
  if (res.status === 401) throw new CloneError("signed-out");
  if (res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0")) throw new CloneError("rate-limited");
  if (res.status === 403 || res.status === 404 || res.status === 451) throw new CloneError("no-access");
  const body: unknown = res.ok ? await res.json().catch(() => undefined) : undefined;
  if (body === undefined) throw new CloneError("failed", "GitHub gave an answer Inspa did not understand. Try again in a moment.");
  return { body, link: res.headers.get("link") ?? "" };
}

const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

function toRepo(raw: unknown, root: string): Repo | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  let parsed: ReturnType<typeof parseFullName>;
  try {
    parsed = parseFullName(r.full_name);
  } catch {
    return null; // a name that could not be a folder is never offered
  }
  const dir = path.join(root, parsed.owner, parsed.name);
  return {
    ...parsed,
    private: r.private === true,
    description: text(r.description),
    pushedAt: text(r.pushed_at),
    defaultBranch: text(r.default_branch),
    cloned: isCloneOf(dir, parsed.fullName),
    path: dir,
  };
}

const int = (v: unknown, fallback: number, max: number) => (typeof v === "number" && Number.isInteger(v) && v >= 1 ? Math.min(v, max) : fallback);

/** The repositories the token can read, most recently pushed first. See the file comment for `q`. */
export async function listRepos(options: ListReposOptions): Promise<RepoList> {
  const page = int(options.page, 1, 10_000);
  const perPage = int(options.perPage, 30, 100);
  const root = path.resolve(options.root);
  const words = (options.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const read = async (p: number, size: number) => {
    const { body, link } = await github(options, `${options.api}/user/repos?sort=pushed&direction=desc&per_page=${size}&page=${p}`);
    const rows = Array.isArray(body) ? body : [];
    return { rows, more: /rel="next"/.test(link) };
  };
  const repos = (rows: unknown[]) => rows.map((row) => toRepo(row, root)).filter((r): r is Repo => r !== null);

  if (words.length === 0) {
    const { rows, more } = await read(page, perPage);
    return { repos: repos(rows), page, hasMore: more };
  }
  const want = page * perPage;
  const found: Repo[] = [];
  for (let p = 1; p <= SEARCH_SCAN_LIMIT / 100 && found.length <= want; p++) {
    const { rows, more } = await read(p, 100);
    for (const repo of repos(rows)) if (words.every((w) => repo.fullName.toLowerCase().includes(w))) found.push(repo);
    if (!more) break;
  }
  return { repos: found.slice(want - perPage, want), page, hasMore: found.length > want };
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Is `url` an address the token may be sent to, given the API it belongs to? */
export function cloneUrlAllowed(url: string, api: string): boolean {
  try {
    const u = new URL(url);
    const a = new URL(api);
    const host = a.hostname === "api.github.com" ? "github.com" : a.hostname;
    if (u.username || u.password || u.search || u.hash || u.hostname !== host) return false;
    return u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.has(u.hostname));
  } catch {
    return false;
  }
}

/** Ask GitHub for the repository: is it readable, and where is it cloned from? */
export async function findCloneUrl(options: GithubCall & { fullName: string }): Promise<string> {
  const { owner, name } = parseFullName(options.fullName);
  const { body } = await github(options, `${options.api}/repos/${owner}/${name}`);
  const url = text((body as Record<string, unknown> | null)?.clone_url);
  if (!url || !cloneUrlAllowed(url, options.api))
    throw new CloneError("failed", "GitHub gave an address for this project that Inspa does not trust, so nothing was downloaded.");
  return url;
}

// ---------------------------------------------------------------- progress

export type ClonePhase = "starting" | "counting" | "receiving" | "resolving" | "checking-out" | "done" | "failed";

export interface CloneStep {
  phase: ClonePhase;
  /** One short line in plain words. */
  text: string;
  /** How far this phase is, 0 to 100, when git says. */
  percent?: number;
  /** `done`: the project folder. */
  path?: string;
  /** `done`: it was already on this computer and nothing was downloaded. */
  existing?: boolean;
  /** `failed`: why. */
  error?: CloneErrorCode;
  /** `failed`: why, in plain words. */
  message?: string;
}

const ORDER: readonly ClonePhase[] = ["starting", "counting", "receiving", "resolving", "checking-out"];

/** What one line of git's progress output says, or null when it says nothing about progress. */
export function parseCloneProgress(line: string): { phase: ClonePhase; percent?: number } | null {
  const m =
    /^(?:remote:\s*)?(Enumerating objects|Counting objects|Compressing objects|Receiving objects|Resolving deltas|Updating files|Checking out files):\s*(?:(\d{1,3})%)?/.exec(
      line.trim(),
    );
  if (!m) return null;
  const what = m[1] as string;
  const phase: ClonePhase =
    what === "Receiving objects" ? "receiving" : what === "Resolving deltas" ? "resolving" : what.endsWith("files") ? "checking-out" : "counting";
  const percent = m[2] === undefined ? undefined : Math.min(100, Number(m[2]));
  return percent === undefined ? { phase } : { phase, percent };
}

/** The plain words of a phase. */
export function cloneText(phase: ClonePhase, percent?: number): string {
  if (phase === "starting") return "Getting ready";
  if (phase === "counting") return "Looking at what is in the project";
  if (phase === "receiving") return percent === undefined ? "Downloading" : `Downloading ${percent}%`;
  if (phase === "resolving") return "Unpacking";
  if (phase === "checking-out") return "Putting the files in place";
  return phase === "done" ? "Done" : CLONE_MESSAGES.failed;
}

/** Why a clone failed, from what git printed. */
export function diagnoseCloneFailure(lines: readonly string[]): CloneErrorCode {
  const out = lines.join("\n");
  if (/No space left on device|Disk quota exceeded|not enough (free )?space|disk full/i.test(out)) return "disk-full";
  if (/xcode-select|xcrun: error|no developer tools were found/i.test(out)) return "git-missing";
  if (
    /Authentication failed|could not read (Username|Password)|Repository not found|repository '.*' not found|requested URL returned error: 40[134]|terminal prompts disabled|Invalid username or (password|token)/i.test(
      out,
    )
  )
    return "no-access";
  if (
    /Could not resolve (host|proxy)|Failed to connect|Couldn't connect|Connection (timed out|refused|reset)|Network is unreachable|Operation timed out|unable to access|early EOF|RPC failed|unexpected disconnect|hung up unexpectedly|SSL/i.test(
      out,
    )
  )
    return "offline";
  if (/Permission denied|Operation not permitted|Read-only file system|could not create (work tree|leading directories)/i.test(out)) return "no-permission";
  return "failed";
}

// ---------------------------------------------------------------- the clone

export type CloneResult = { ok: true; path: string; existing: boolean; log: string[] } | { ok: false; error: CloneErrorCode; message: string; log: string[] };

export interface CloneOptions {
  /** `owner/name`, for the folder check only. */
  fullName: string;
  /** The plain https address ({@link findCloneUrl}). It is what `origin` will point at. */
  url: string;
  /** A checked folder ({@link resolveDestination}`.dest`). */
  dest: string;
  /** Omit for a public repository. */
  token?: string | null;
  /** The git to run. Default: `INSPA_GIT`, else `git` on PATH. */
  git?: string;
  env?: Env;
  /** git may print nothing for this long. Default 2 minutes. */
  idleTimeoutMs?: number;
}

export interface CloneRun extends AsyncIterable<CloneStep> {
  /** Resolves when the clone has ended, one way or the other. Never rejects. */
  result: Promise<CloneResult>;
  /** Stop git and remove everything it wrote. */
  cancel(): Promise<CloneResult>;
  current(): CloneStep;
  steps(): CloneStep[];
  /** Get each new step. Returns the unsubscribe function. */
  onStep(listener: (step: CloneStep) => void): () => void;
  /** The folder the project will be in. */
  dest: string;
  pid: number | undefined;
}

/**
 * Answers git's "Username for '<origin>':" and "Password for '<scheme>://<user>@<host>':" from the
 * environment, and only for the host being cloned from. It holds no secret.
 */
const ASKPASS = `#!/bin/sh
case "$1" in
  "Username for '$INSPA_GIT_ORIGIN'"*) printf '%s\\n' "$INSPA_GIT_USER" ;;
  "Password for '$INSPA_GIT_SCHEME://$INSPA_GIT_USER@$INSPA_GIT_HOST'"*) printf '%s\\n' "$INSPA_GIT_TOKEN" ;;
esac
`;
const ASKPASS_USER = "x-access-token";

/** The askpass script's path, written (0700, in the 0700 config folder) when missing or changed. */
export function askpassPath(env: Env = process.env): string {
  const file = path.join(configDir(env), "git-askpass.sh");
  let current: string | null = null;
  try {
    current = readFileSync(file, "utf8");
  } catch {
    // written below
  }
  if (current !== ASKPASS) {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, ASKPASS, { mode: 0o700 });
    renameSync(tmp, file);
  }
  chmodSync(file, 0o700);
  return file;
}

/** What lets one git process sign in to `url`'s host with `token`: the askpass script and its answers, for that process only. */
export function askpassEnv(url: URL, token: string, env: Env = process.env): Record<string, string> {
  return {
    GIT_ASKPASS: askpassPath(env),
    INSPA_GIT_ORIGIN: url.origin,
    INSPA_GIT_SCHEME: url.protocol.replace(":", ""),
    INSPA_GIT_HOST: url.host,
    INSPA_GIT_USER: ASKPASS_USER,
    INSPA_GIT_TOKEN: token,
  };
}

/** The arguments of the one git command. No secret is ever among them. */
export function cloneArgs(url: string, into: string): string[] {
  // No credential helper: nothing may answer instead of the askpass script, and nothing may store the token.
  return ["-c", "credential.helper=", "clone", "--progress", "--origin", "origin", "--", url, into];
}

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

const MAX_LOG_LINES = 200;

/** Start cloning. Returns at once; see {@link CloneRun}. Never throws: a bad start is a `failed` step. */
export function cloneRepo(options: CloneOptions): CloneRun {
  const env = options.env ?? process.env;
  const dest = path.resolve(options.dest);
  const token = options.token || null;
  const idleTimeoutMs = options.idleTimeoutMs ?? 120_000;

  const steps: CloneStep[] = [];
  const listeners = new Set<(step: CloneStep) => void>();
  let waiters: Array<() => void> = [];
  let finished = false;
  const log: string[] = [];
  const push = (step: CloneStep) => {
    steps.push(step);
    for (const l of [...listeners]) l(step);
    const wake = waiters;
    waiters = [];
    for (const w of wake) w();
  };
  let phase: ClonePhase = "starting";
  const progress = (next: ClonePhase, percent?: number) => {
    if (finished || ORDER.indexOf(next) < ORDER.indexOf(phase)) return;
    phase = next;
    const line = cloneText(next, percent);
    if (steps[steps.length - 1]?.text === line) return;
    push(percent === undefined ? { phase: next, text: line } : { phase: next, text: line, percent });
  };
  progress("starting");

  // git clones into a hidden folder next to the destination; it becomes the destination only when complete.
  const parent = path.dirname(dest);
  const partial = path.join(parent, `.${path.basename(dest)}.cloning-${randomBytes(4).toString("hex")}`);
  let madeFrom: string | undefined;
  const cleanUp = () => {
    rmSync(partial, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    // The folders made for this clone go too, as long as nothing else is in them.
    for (let d = parent; madeFrom && inside(d, path.dirname(madeFrom)); d = path.dirname(d)) {
      try {
        rmdirSync(d);
      } catch {
        break;
      }
    }
  };

  let child: ChildProcess | undefined;
  let stopped: "cancelled" | "timeout" | undefined;
  let spawnError: Error | undefined;
  let idle: NodeJS.Timeout | undefined;
  const alive = () => !!child && child.exitCode === null && child.signalCode === null && !spawnError;
  const kill = (why: "cancelled" | "timeout") => {
    if (!child?.pid || !alive()) return;
    stopped ??= why;
    const pid = child.pid;
    signalTree(pid, "SIGTERM");
    setTimeout(() => alive() && signalTree(pid, "SIGKILL"), 2000).unref();
  };
  const onParentExit = () => {
    if (child?.pid !== undefined) signalTree(child.pid, "SIGKILL");
    rmSync(partial, { recursive: true, force: true });
  };

  const fail = (error: CloneErrorCode): CloneResult => ({ ok: false, error, message: CLONE_MESSAGES[error], log: [...log] });
  const finish = (outcome: CloneResult): CloneResult => {
    finished = true;
    push(
      outcome.ok
        ? { phase: "done", text: "Done", path: outcome.path, existing: outcome.existing }
        : { phase: "failed", text: outcome.message, error: outcome.error, message: outcome.message },
    );
    return outcome;
  };

  const work = async (): Promise<CloneResult> => {
    let url: URL;
    try {
      url = new URL(options.url);
    } catch {
      return fail("failed");
    }
    // A token is never sent in clear over a network, and never rides in the address.
    if (url.username || url.password || (token && url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))))
      return fail("failed");
    const state = resolveDestinationState(dest, options.fullName);
    if (state instanceof CloneError) return fail(state.code);
    if (state === "cloned") return { ok: true, path: dest, existing: true, log: [] };

    const gitEnv: NodeJS.ProcessEnv = { ...process.env, ...env, LC_ALL: "C", LANG: "C", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
    delete gitEnv.SSH_ASKPASS;
    delete gitEnv.GIT_ASKPASS;
    try {
      madeFrom = mkdirSync(parent, { recursive: true });
      if (token) Object.assign(gitEnv, askpassEnv(url, token, env));
    } catch (e) {
      return fail((e as NodeJS.ErrnoException).code === "ENOSPC" ? "disk-full" : "no-permission");
    }

    const exitCode = await new Promise<number | null>((resolve) => {
      const after = Date.now();
      try {
        child = spawn(options.git ?? env.INSPA_GIT ?? "git", cloneArgs(url.href, partial), {
          cwd: parent,
          env: gitEnv,
          stdio: ["ignore", "pipe", "pipe"],
          detached: !isWindows,
          windowsHide: true,
        });
        recordGroup(child, after, "git clone");
      } catch (e) {
        spawnError = e as Error;
        return resolve(null);
      }
      process.once("exit", onParentExit);
      const armIdle = () => {
        clearTimeout(idle);
        idle = setTimeout(() => kill("timeout"), idleTimeoutMs);
      };
      armIdle();
      const read = (stream: NodeJS.ReadableStream | null) => {
        let rest = "";
        const take = (raw: string) => {
          const line = (token ? raw.split(token).join("***") : raw).trim();
          if (!line) return;
          const p = parseCloneProgress(line);
          if (p) return progress(p.phase, p.percent);
          log.push(line);
          if (log.length > MAX_LOG_LINES) log.shift();
        };
        stream?.on("data", (buf: Buffer) => {
          armIdle();
          // git redraws a progress line with a carriage return: each redraw is a line here.
          const parts = (rest + buf.toString()).split(/[\r\n]/);
          rest = parts.pop() ?? "";
          parts.forEach(take);
        });
        stream?.on("end", () => take(rest));
      };
      read(child.stdout);
      read(child.stderr);
      child.once("error", (e) => {
        spawnError = e;
        resolve(null);
      });
      child.once("close", (code) => resolve(code));
    });
    clearTimeout(idle);
    process.off("exit", onParentExit);

    if (exitCode === 0 && !stopped) {
      try {
        if (existsSync(dest)) rmdirSync(dest); // the empty folder that was there; anything else makes this throw
        renameSync(partial, dest);
        return { ok: true, path: dest, existing: false, log: [...log] };
      } catch (e) {
        cleanUp();
        return fail((e as NodeJS.ErrnoException).code === "ENOTEMPTY" ? "folder-taken" : "no-permission");
      }
    }
    cleanUp();
    if (stopped) return fail(stopped);
    if (spawnError) return fail((spawnError as NodeJS.ErrnoException).code === "ENOENT" ? "git-missing" : "failed");
    return fail(diagnoseCloneFailure(log));
  };

  const result = work()
    .catch(() => {
      cleanUp();
      return fail("failed");
    })
    .then(finish);

  return {
    result,
    dest,
    get pid() {
      return child?.pid;
    },
    cancel: () => {
      // Before git has started there is nothing to kill: `stopped` makes the outcome a cancel all the same.
      if (!finished) stopped ??= "cancelled";
      kill("cancelled");
      return result;
    },
    current: () => steps[steps.length - 1] as CloneStep,
    steps: () => [...steps],
    onStep: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    [Symbol.asyncIterator](): AsyncIterator<CloneStep> {
      let i = 0;
      return {
        next: async (): Promise<IteratorResult<CloneStep>> => {
          while (i >= steps.length && !finished) await new Promise<void>((r) => waiters.push(r));
          const step = steps[i];
          if (step === undefined) return { value: undefined, done: true };
          i++;
          return { value: step, done: false };
        },
      };
    },
  };
}

/** What is at `dest` right now, for the last check before git starts (the caller's check may be old). */
function resolveDestinationState(dest: string, fullName: string): "new" | "empty" | "cloned" | CloneError {
  try {
    if (!statSync(dest).isDirectory()) return new CloneError("folder-taken");
  } catch {
    return "new";
  }
  if (isCloneOf(dest, fullName)) return "cloned";
  try {
    return readdirSync(dest).length === 0 ? "empty" : new CloneError("folder-taken");
  } catch {
    return new CloneError("no-permission");
  }
}
