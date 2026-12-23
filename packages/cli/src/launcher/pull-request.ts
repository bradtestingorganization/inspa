/**
 * Open a pull request's branch on this computer (#1668): the launcher half of "Open in Inspa".
 * The routes are routes/pull.ts; the screen with the confirmation is packages/ui/src/launcher/screens/open-pull/.
 *
 * ## Interface
 * - `parsePullLink(body)` checks a request strictly and answers a {@link PullLink}, or throws a
 *   {@link PullError} (400) in plain words. Only github.com; `owner`/`repo` are GitHub names; `branch` is a
 *   branch name git accepts (no `..`, no leading `-`, nothing that could be an option or a path out);
 *   `headSha` is 40 hex characters; `pr` a number; `headRepo` an `owner/name`; `confirmedSha` (the commit
 *   the confirmation showed, sent by the page with Open) is 40 hex characters. Nothing else is read.
 * - `describePull(link, deps)` reads the pull request from GitHub (title, author, head repo, fork or not,
 *   head branch and commit, whether maintainers can push to a fork) and finds the clone it would use.
 *   It clones, fetches, installs and runs nothing: it is what the confirmation shows.
 * - `preparePull(link, deps)` does the git part, after the person confirmed: clone when there is no clone
 *   (clone.ts, the GitHub sign-in when there is one), fetch the branch (a fork: `pull/<n>/head` from the
 *   base repository, never adding the fork as a remote), then by default a git worktree of its own under the
 *   app's data folder, so the designer's own checkout is never changed. `mode: "checkout"` uses the clone
 *   itself, and only when its working tree is clean. It reports {@link PullStep}s and resolves with the
 *   folder to open and whether the pull request moved past the commit the link named. It never deletes a
 *   folder: a folder at the worktree's place that is not this clone's worktree is left alone and named in
 *   the refusal ({@link inspectPullFolder}). When what was fetched is not the commit the person confirmed
 *   (`confirmedSha`), or no commit could be shown beforehand, the last step carries a note saying so: the
 *   page shows it before anything is installed or run.
 * - `findLocalClone(link, deps)` is the clone of that repository on this computer: a recent project whose
 *   `origin` is that repository (by normalised remote URL), else the projects folder's `<owner>/<repo>`.
 * - `isTrusted` / `setTrusted`: "Trust this repository", per repository, only after an explicit choice.
 *
 * ## Hand-off
 * The worktree's branch (`inspa/pr-<n>`) carries what a hand-off needs in git config:
 * `branch.<b>.inspaPullRequest` (the PR's page), `inspaPushTo` (`origin`, the fork's https address when
 * its owner lets maintainers push, or `none`), `inspaPushBranch` (the PR's branch) and `inspaBaseBranch`.
 * The session hand-off (packages/cli/src/api.ts) reads them: it pushes onto the PR's branch, or, when the
 * branch cannot be pushed to, makes a new branch on the base repository and says why.
 */
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { configDir, type Env } from "../config-dir.js";
import { askpassPath, cloneRepo, CloneError, parseFullName, resolveDestination, type CloneRun, type CloneStep } from "./clone.js";
import { listRecents } from "./recents.js";

// ---------------------------------------------------------------- the request

export interface PullLink {
  host: "github.com";
  owner: string;
  repo: string;
  /** `owner/repo`. */
  fullName: string;
  pr?: number;
  branch?: string;
  /** `owner/name` of the repository the branch lives in, when the caller knows it (a fork). */
  headRepo?: string;
  headSha?: string;
  /** The newest commit the confirmation showed, sent by the page with Open; never part of a link. */
  confirmedSha?: string;
}

/**
 * Text from outside (a PR title, a login) made safe to show beside facts: control characters, bidirectional
 * overrides and invisible characters are removed, so it cannot reorder or pose as the rows around it.
 */
export function cleanText(text: string): string {
  // Cc: control characters. Cf: format characters (the bidirectional marks and overrides, zero-width ones).
  return text
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A refusal with an HTTP status; the message is a sentence a designer can read. */
export class PullError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "PullError";
  }
}

const SHA = /^[0-9a-f]{40}$/;
export const MAX_BRANCH_CHARS = 200;

/** A branch name git accepts and that cannot be read as an option, a path out, or a revision expression. */
export function isBranchName(name: unknown): name is string {
  if (typeof name !== "string" || name.length === 0 || name.length > MAX_BRANCH_CHARS) return false;
  if (!/^[A-Za-z0-9._/+-]+$/.test(name)) return false;
  if (name.startsWith("-") || name.startsWith("/") || name.endsWith("/") || name.endsWith(".") || name.endsWith(".lock")) return false;
  if (name.includes("..") || name.includes("//") || name === "HEAD") return false;
  return name.split("/").every((part) => part.length > 0 && !part.startsWith("."));
}

/** Check a request field by field. Unknown fields are ignored; each known one must be exactly right. */
export function parsePullLink(body: unknown): PullLink {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (b.host !== undefined && b.host !== "github.com") throw new PullError(400, "Inspa can open pull requests from github.com only.");
  let names: ReturnType<typeof parseFullName>;
  try {
    names = parseFullName(`${typeof b.owner === "string" ? b.owner : ""}/${typeof b.repo === "string" ? b.repo : ""}`);
  } catch {
    throw new PullError(400, "That link does not name a GitHub repository Inspa can open.");
  }
  const link: PullLink = { host: "github.com", owner: names.owner, repo: names.name, fullName: names.fullName };
  if (b.pr !== undefined && b.pr !== null && b.pr !== "") {
    const n = typeof b.pr === "number" ? b.pr : typeof b.pr === "string" && /^\d{1,9}$/.test(b.pr) ? Number(b.pr) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > 999_999_999) throw new PullError(400, "That link's pull request number is not a number GitHub uses.");
    link.pr = n;
  }
  if (b.branch !== undefined && b.branch !== null && b.branch !== "") {
    if (!isBranchName(b.branch)) throw new PullError(400, "That link's branch name is not one Inspa can check out.");
    link.branch = b.branch;
  }
  if (b.headRepo !== undefined && b.headRepo !== null && b.headRepo !== "") {
    try {
      link.headRepo = parseFullName(b.headRepo).fullName;
    } catch {
      throw new PullError(400, "That link's fork is not a GitHub repository name.");
    }
  }
  if (b.headSha !== undefined && b.headSha !== null && b.headSha !== "") {
    if (typeof b.headSha !== "string" || !SHA.test(b.headSha.toLowerCase())) throw new PullError(400, "That link's commit is not a full git commit id.");
    link.headSha = b.headSha.toLowerCase();
  }
  if (b.confirmedSha !== undefined && b.confirmedSha !== null && b.confirmedSha !== "") {
    if (typeof b.confirmedSha !== "string" || !SHA.test(b.confirmedSha.toLowerCase()))
      throw new PullError(400, "That request's confirmed commit is not a full git commit id.");
    link.confirmedSha = b.confirmedSha.toLowerCase();
  }
  if (link.pr === undefined && link.branch === undefined) throw new PullError(400, "That link names neither a pull request nor a branch.");
  return link;
}

// ---------------------------------------------------------------- remotes and clones

/** `github.com/owner/repo` (lower case) for any way of writing a GitHub remote, or null. Credentials are dropped. */
export function normaliseRemote(url: string): string | null {
  const raw = url.trim();
  let host: string;
  let rest: string;
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)(.+)$/.exec(raw);
  if (scp && !/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    host = scp[1]!;
    rest = scp[2]!;
  } else {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      return null;
    }
    if (!/^(https?|ssh|git):$/.test(u.protocol)) return null;
    host = u.hostname;
    rest = u.pathname;
  }
  const parts = rest
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return `${host.toLowerCase()}/${parts[0].toLowerCase()}/${parts[1].toLowerCase()}`;
}

const want = (link: Pick<PullLink, "owner" | "repo">) => `github.com/${link.owner.toLowerCase()}/${link.repo.toLowerCase()}`;

export interface GitResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Run git with no shell; `env` is added to this process's environment. */
export function git(args: string[], opts: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = spawn(process.env.INSPA_GIT ?? "git", args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", LANG: "C" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (b: Buffer) => (stdout += b.toString()));
    child.stderr.on("data", (b: Buffer) => (stderr += b.toString()));
    const timer = setTimeout(() => child.kill("SIGTERM"), opts.timeoutMs ?? 120_000);
    child.once("error", (e) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: e.message });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

/** The top folder of the git repository `dir` is in, or null. */
async function topLevel(dir: string): Promise<string | null> {
  const r = await git(["rev-parse", "--show-toplevel"], { cwd: dir, timeoutMs: 10_000 });
  return r.code === 0 && r.stdout ? realpathSync(r.stdout) : null;
}

async function originUrl(dir: string): Promise<string | null> {
  const r = await git(["config", "--get", "remote.origin.url"], { cwd: dir, timeoutMs: 10_000 });
  return r.code === 0 && r.stdout ? r.stdout : null;
}

/** Tracked files with changes (untracked files do not count: a checkout keeps them). */
export async function isDirty(dir: string): Promise<boolean> {
  const r = await git(["status", "--porcelain", "--untracked-files=no"], { cwd: dir, timeoutMs: 30_000 });
  return r.code !== 0 || r.stdout.length > 0;
}

const isFolder = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

export interface LocalClone {
  /** The repository's top folder. */
  path: string;
  dirty: boolean;
  /** Where it was found. */
  from: "recents" | "projects-folder";
}

export interface CloneLookup {
  recentsFile: string;
  /** The projects folder ({@link projectsRoot}). */
  root: string;
}

/** The clone of the link's repository on this computer, or null. Reads; changes nothing. */
export async function findLocalClone(link: PullLink, deps: CloneLookup): Promise<LocalClone | null> {
  const seen = new Set<string>();
  const candidates: Array<[string, LocalClone["from"]]> = [];
  try {
    for (const r of listRecents(deps.recentsFile)) if (!r.missing) candidates.push([r.path, "recents"]);
  } catch {
    /* no recents */
  }
  candidates.push([path.join(deps.root, link.owner, link.repo), "projects-folder"]);
  for (const [dir, from] of candidates) {
    if (!isFolder(dir)) continue;
    const top = await topLevel(dir);
    if (!top || seen.has(top)) continue;
    seen.add(top);
    // A worktree Inspa made for a pull request is not "the designer's clone".
    if (existsSync(path.join(top, ".git")) && !isFolder(path.join(top, ".git"))) continue;
    const origin = await originUrl(top);
    if (origin && normaliseRemote(origin) === want(link)) return { path: top, dirty: await isDirty(top), from };
  }
  return null;
}

// ---------------------------------------------------------------- GitHub

export interface PullInfo {
  owner: string;
  repo: string;
  fullName: string;
  pr: number | null;
  /** The PR page, e.g. https://github.com/acme/site/pull/12. */
  url: string | null;
  title: string | null;
  /** The PR author's GitHub login; null when GitHub could not be asked (`checked: false`). */
  author: string | null;
  /** The branch lives in another repository than the one the PR is against. */
  fork: boolean;
  /** `owner/name` of the repository the branch is in (null: a fork that was deleted). */
  headRepo: string | null;
  branch: string | null;
  /** The newest commit of the PR as GitHub has it, else the link's. */
  headSha: string | null;
  /** The branch the PR is against. */
  baseBranch: string | null;
  /** `open`, `closed`, `merged`, or null when unknown. */
  state: string | null;
  /** The link named a commit and the PR has moved past it. */
  moved: boolean;
  /** Inspa could push a hand-off onto the PR's branch (its own repository, or a fork whose owner allows it). */
  canPush: boolean;
  /** GitHub answered: the fields are GitHub's, not the link's. */
  checked: boolean;
  /** Why GitHub could not be asked, in words. */
  notice?: string;
}

export interface GithubDeps {
  /** e.g. https://api.github.com */
  api: string | null;
  token: string | null;
  fetch?: typeof fetch;
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
/** GitHub's text for a row of the confirmation: cleaned ({@link cleanText}) and cut; null when nothing is left. */
const shown = (v: unknown, max: number): string | null => (typeof v === "string" ? cleanText(v).slice(0, max) || null : null);

/** What the link alone says, for when GitHub cannot be asked. */
function fromLink(link: PullLink, notice: string): PullInfo {
  const fork = !!link.headRepo && link.headRepo.toLowerCase() !== link.fullName.toLowerCase();
  return {
    owner: link.owner,
    repo: link.repo,
    fullName: link.fullName,
    pr: link.pr ?? null,
    url: link.pr ? `https://github.com/${link.fullName}/pull/${link.pr}` : null,
    title: null,
    author: null,
    fork,
    headRepo: link.headRepo ?? link.fullName,
    branch: link.branch ?? null,
    headSha: link.headSha ?? null,
    baseBranch: null,
    state: null,
    moved: false,
    canPush: !fork && !!link.branch,
    checked: false,
    notice,
  };
}

/** The pull request as GitHub has it. GitHub's answer wins over the link: a link can be made by anyone. */
export async function readPull(link: PullLink, deps: GithubDeps): Promise<PullInfo> {
  if (link.pr === undefined) {
    const { notice: _none, ...info } = fromLink(link, "");
    return info;
  }
  if (!deps.api) return fromLink(link, "Inspa could not check this pull request with GitHub.");
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(`${deps.api}/repos/${link.owner}/${link.repo}/pulls/${link.pr}`, {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "inspa",
        "x-github-api-version": "2022-11-28",
        ...(deps.token ? { authorization: `Bearer ${deps.token}` } : {}),
      },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return fromLink(link, "Inspa could not reach GitHub to check this pull request.");
  }
  if (res.status === 404 || res.status === 403 || res.status === 401) {
    return fromLink(
      link,
      deps.token
        ? "GitHub says you can't see this pull request with the account you signed in with."
        : "GitHub did not show this pull request: it may be private. Sign in with GitHub to open it.",
    );
  }
  // GitHub's pull request object: only the fields read below, each checked where it is read.
  interface GithubPull {
    title?: unknown;
    state?: unknown;
    merged_at?: unknown;
    maintainer_can_modify?: unknown;
    user?: { login?: unknown } | null;
    head?: { ref?: unknown; sha?: unknown; repo?: { full_name?: unknown } | null } | null;
    base?: { ref?: unknown; repo?: { full_name?: unknown } | null } | null;
  }
  const body = (res.ok ? await res.json().catch(() => null) : null) as GithubPull | null;
  if (!body) return fromLink(link, "GitHub gave an answer Inspa did not understand.");
  const head = body.head ?? {};
  const base = body.base ?? {};
  const baseRepo = str(base.repo?.full_name) ?? link.fullName;
  // A head repository name that is not a GitHub `owner/name` is treated like a deleted fork: shown as unknown.
  let headRepo: string | null = null;
  try {
    const named = str(head.repo?.full_name);
    if (named) headRepo = parseFullName(named).fullName;
  } catch {
    headRepo = null;
  }
  const fork = headRepo === null || headRepo.toLowerCase() !== baseRepo.toLowerCase();
  const branch = isBranchName(head.ref) ? head.ref : null;
  const headSha = typeof head.sha === "string" && SHA.test(head.sha) ? head.sha : null;
  return {
    owner: link.owner,
    repo: link.repo,
    fullName: link.fullName,
    pr: link.pr,
    url: `https://github.com/${link.fullName}/pull/${link.pr}`,
    title: shown(body.title, 300),
    author: shown(body.user?.login, 100),
    fork,
    headRepo,
    branch,
    headSha,
    baseBranch: isBranchName(base.ref) ? base.ref : null,
    state: body.merged_at ? "merged" : str(body.state),
    moved: !!(link.headSha && headSha && link.headSha !== headSha),
    canPush: !!branch && (!fork || (headRepo !== null && body.maintainer_can_modify === true)),
    checked: true,
  };
}

// ---------------------------------------------------------------- trust

export const trustedPath = (env: Env = process.env) => path.join(configDir(env), "trusted-repos.json");

function readTrusted(file: string): string[] {
  try {
    const data = JSON.parse(readFileSync(file, "utf8")) as { repos?: unknown };
    return Array.isArray(data.repos) ? data.repos.filter((r): r is string => typeof r === "string" && r.length < 300) : [];
  } catch {
    return [];
  }
}

/** Has the person chosen to trust this repository? Per repository, never per website. */
export function isTrusted(file: string, link: Pick<PullLink, "owner" | "repo">): boolean {
  return readTrusted(file).includes(want(link));
}

export function setTrusted(file: string, link: Pick<PullLink, "owner" | "repo">, trusted: boolean): void {
  const key = want(link);
  const repos = readTrusted(file).filter((r) => r !== key);
  if (trusted) repos.push(key);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ version: 1, repos }, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

// ---------------------------------------------------------------- describe

export interface Description extends PullInfo {
  /** The clone that would be used, or null: it would be downloaded into `cloneTo`. */
  local: LocalClone | null;
  cloneTo: string;
  /** Where the pull request's own worktree goes (the default). */
  worktree: string;
  trusted: boolean;
  /**
   * `short` only when the person trusts the repository AND GitHub said the branch is in that repository.
   * A fork, or a pull request GitHub could not be asked about (author and origin unknown), is `full`:
   * trust in a repository never covers code whose origin was not checked.
   */
  warning: "full" | "short";
}

/** Which warning the confirmation shows ({@link Description.warning}). */
export const warningFor = (d: Pick<Description, "trusted" | "fork" | "checked">): "full" | "short" => (d.trusted && d.checked && !d.fork ? "short" : "full");

export interface DescribeDeps extends GithubDeps, CloneLookup {
  trustFile: string;
  env?: Env;
}

/** Everything the confirmation shows. Starts nothing. */
export async function describePull(link: PullLink, deps: DescribeDeps): Promise<Description> {
  const [info, local] = await Promise.all([readPull(link, deps), findLocalClone(link, deps)]);
  const trusted = isTrusted(deps.trustFile, link);
  return {
    ...info,
    local,
    cloneTo: path.join(deps.root, link.owner, link.repo),
    worktree: worktreePath(link, info, deps.env),
    trusted,
    warning: warningFor({ trusted, fork: info.fork, checked: info.checked }),
  };
}

// ---------------------------------------------------------------- prepare

/** `pr-12`, or `branch-<name>` for a branch without a PR number. */
function slugOf(link: PullLink, info: Pick<PullInfo, "branch">): string {
  if (link.pr !== undefined) return `pr-${link.pr}`;
  return `branch-${(info.branch ?? link.branch ?? "head").replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 80)}`;
}

/** The PR's own worktree: `<data folder>/pull-requests/<owner>/<repo>/pr-<n>`. */
export function worktreePath(link: PullLink, info: Pick<PullInfo, "branch">, env: Env = process.env): string {
  return path.join(configDir(env), "pull-requests", link.owner, link.repo, slugOf(link, info));
}

export const localBranchOf = (link: PullLink, info: Pick<PullInfo, "branch">) => `inspa/${slugOf(link, info)}`;

/** The git folder a working tree's history lives in (the clone's `.git`, also for its worktrees), or null. */
async function commonDir(dir: string): Promise<string | null> {
  const r = await git(["rev-parse", "--git-common-dir"], { cwd: dir, timeoutMs: 10_000 });
  if (r.code !== 0 || !r.stdout) return null;
  try {
    return realpathSync(path.resolve(dir, r.stdout));
  } catch {
    return null;
  }
}

/** `folder` is a working tree of its own (not a subfolder of one) and belongs to `clone`. */
async function isWorktreeOf(folder: string, clone: string): Promise<boolean> {
  let real: string;
  try {
    real = realpathSync(folder);
  } catch {
    return false;
  }
  if ((await topLevel(folder)) !== real) return false;
  const [mine, theirs] = await Promise.all([commonDir(folder), commonDir(clone)]);
  return mine !== null && mine === theirs;
}

export type PullFolder =
  /** Nothing is there, or an empty folder: a worktree can be made. */
  | { state: "free" }
  /** This clone's worktree from an earlier time: reuse it. */
  | { state: "worktree" }
  /** Something else is there. It is left exactly as it is; `message` names it and says why. */
  | { state: "refused"; message: string };

/**
 * What is at the place the pull request's worktree goes. Inspa deletes nothing there, ever: a folder it
 * cannot prove is this clone's worktree may hold the designer's work (a worktree whose clone was moved or
 * removed looks like "not a worktree" to git). The one repair tried is git's own `worktree repair`, which
 * reconnects a worktree to a clone that moved and changes no file of the working tree.
 */
export async function inspectPullFolder(folder: string, clone: string | null): Promise<PullFolder> {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(folder);
  } catch {
    return { state: "free" };
  }
  const untouched = "Inspa did not touch it.";
  if (stat.isSymbolicLink())
    return {
      state: "refused",
      message: `${folder} is a link to another place, not a folder Inspa made. ${untouched} Remove the link, then open the pull request again.`,
    };
  if (!stat.isDirectory())
    return {
      state: "refused",
      message: `${folder} is a file, where the pull request's folder should be. ${untouched} Move or remove it, then open the pull request again.`,
    };
  let hasGit = true;
  try {
    lstatSync(path.join(folder, ".git"));
  } catch {
    hasGit = false;
  }
  if (!hasGit) {
    if (readdirSync(folder).length === 0) return { state: "free" };
    return {
      state: "refused",
      message: `${folder} already exists and holds files Inspa did not put there. ${untouched} Move or remove that folder, then open the pull request again.`,
    };
  }
  if (clone) {
    if (await isWorktreeOf(folder, clone)) return { state: "worktree" };
    // The clone moved: git can reconnect the two, without touching the working tree's files.
    await git(["worktree", "repair", folder], { cwd: clone, timeoutMs: 30_000 });
    if (await isWorktreeOf(folder, clone)) return { state: "worktree" };
  }
  // `clone === null`: no copy of the project was found on this computer, so no copy can own this folder.
  return {
    state: "refused",
    message: `${folder} holds this pull request from an earlier time, but it belongs to a copy of the project that has moved or was removed${clone ? ` (not ${clone})` : ""}. ${untouched} Any work of yours in it is still there: move it somewhere safe and remove the folder, then open the pull request again.`,
  };
}

export type PullPhase = "clone" | "fetch" | "worktree" | "checkout" | "done" | "failed";

export interface PullStep {
  phase: PullPhase;
  /** One line in plain words. */
  text: string;
  percent?: number;
  /** `done`: the folder to open. */
  path?: string;
  /** `done`: the commit that is checked out. */
  sha?: string;
  /** `done`: the PR has commits the link did not name. */
  moved?: boolean;
  /** `done`: something the person should know (kept local changes, a fork that cannot be pushed to). */
  notes?: string[];
  /** `failed`: why, in words. */
  message?: string;
}

export interface PrepareOptions extends CloneLookup {
  link: PullLink;
  /** What describePull answered (the PR as GitHub has it). */
  info: PullInfo;
  /** `worktree` (default): a folder of its own. `checkout`: the clone itself, only when it is clean. */
  mode?: "worktree" | "checkout";
  token: string | null;
  env?: Env;
  onStep(step: PullStep): void;
  /** The clone runs of the launcher (routes/repos.ts keeps them), so Cancel there stops this one too. */
  clones?: Map<string, CloneRun>;
}

/** The environment git needs to fetch over https with the GitHub sign-in (askpass, as clone.ts does). */
function fetchEnv(token: string | null, origin: string | null, env: Env): NodeJS.ProcessEnv {
  if (!token || !origin) return {};
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return {};
  }
  if (u.protocol !== "https:" || u.hostname !== "github.com" || u.username || u.password) return {};
  return {
    GIT_ASKPASS: askpassPath(env),
    INSPA_GIT_ORIGIN: u.origin,
    INSPA_GIT_SCHEME: "https",
    INSPA_GIT_HOST: u.host,
    INSPA_GIT_USER: "x-access-token",
    INSPA_GIT_TOKEN: token,
  };
}

const short = (sha: string) => sha.slice(0, 7);

function fetchFailure(r: GitResult, token: string | null): string {
  const out = token ? `${r.stderr}\n${r.stdout}`.split(token).join("***") : `${r.stderr}\n${r.stdout}`;
  if (/couldn't find remote ref|not our ref|no such ref/i.test(out))
    return "GitHub no longer has this branch: the pull request may have been closed and its branch deleted.";
  if (/Authentication failed|could not read (Username|Password)|Repository not found|terminal prompts disabled|returned error: 40[134]/i.test(out)) {
    return "GitHub did not let Inspa download this branch. Sign in with GitHub with an account that can see the repository, then try again.";
  }
  if (/Could not resolve host|unable to access|Failed to connect|timed out|Network is unreachable/i.test(out))
    return "Can't reach GitHub. Check your internet connection and try again.";
  return "Inspa could not download this pull request's branch. Try again, and if it keeps happening, show the details to a developer on the team.";
}

/**
 * Clone (if needed), fetch, and check out the pull request. Resolves with the last step (`done` or `failed`);
 * never throws.
 */
export async function preparePull(opts: PrepareOptions): Promise<PullStep> {
  const { link, info, onStep } = opts;
  const env = opts.env ?? process.env;
  const fail = (message: string): PullStep => {
    const step: PullStep = { phase: "failed", text: message, message };
    onStep(step);
    return step;
  };
  try {
    // 1. The clone: the designer's own, or a new one in the projects folder.
    let local = await findLocalClone(link, opts);
    if (!local) {
      // No copy of the project here: a folder already at the pull request's place cannot belong to the copy
      // about to be downloaded, so it is refused now, before the download.
      if (opts.mode !== "checkout") {
        const taken = await inspectPullFolder(worktreePath(link, info, env), null);
        if (taken.state === "refused") return fail(taken.message);
      }
      onStep({ phase: "clone", text: "Downloading the project" });
      let dest: string;
      try {
        ({ dest } = resolveDestination({ fullName: link.fullName, root: opts.root }));
      } catch (e) {
        return fail(e instanceof CloneError ? e.message : String(e));
      }
      let run = opts.clones?.get(dest);
      if (!run) {
        run = cloneRepo({ fullName: link.fullName, url: `https://github.com/${link.fullName}.git`, dest, token: opts.token, env });
        const started = run;
        opts.clones?.set(dest, started);
        void started.result.then(() => opts.clones?.get(dest) === started && opts.clones.delete(dest));
      }
      const off = run.onStep((s: CloneStep) => {
        if (s.phase !== "done" && s.phase !== "failed") onStep({ phase: "clone", text: s.text, ...(s.percent !== undefined ? { percent: s.percent } : {}) });
      });
      const result = await run.result;
      off();
      if (!result.ok) {
        return fail(
          result.error === "no-access" && !opts.token
            ? "GitHub did not let Inspa download this project. If it is private, sign in with GitHub first."
            : result.message,
        );
      }
      const top = await topLevel(result.path);
      if (!top) return fail("The project was downloaded but git does not see it. Try again.");
      local = { path: top, dirty: false, from: "projects-folder" };
    }
    const clone = local.path;
    const origin = await originUrl(clone);
    const authEnv = fetchEnv(opts.token, origin, env);

    // Before anything is downloaded: is the place for the pull request's folder free, or this clone's worktree?
    // Anything else there is refused and left as it is (it may hold work that is not handed off).
    const place = opts.mode === "checkout" ? null : await inspectPullFolder(worktreePath(link, info, env), clone);
    if (place?.state === "refused") return fail(place.message);

    // 2. Fetch the branch. A fork's branch comes from the base repository's pull/<n>/head: no fork remote.
    const sameRepo = !info.fork && !!info.branch;
    const ref = sameRepo ? `refs/remotes/origin/${info.branch}` : `refs/inspa/pull/${link.pr ?? slugOf(link, info)}`;
    let source: string;
    if (sameRepo) source = `refs/heads/${info.branch}`;
    else if (link.pr !== undefined) source = `refs/pull/${link.pr}/head`;
    else return fail("This branch is in another repository. Open it from its pull request instead.");
    onStep({ phase: "fetch", text: info.branch ? `Getting the branch ${info.branch}` : `Getting pull request #${link.pr}` });
    const fetched = await git(["-c", "protocol.version=2", "fetch", "--no-tags", "--quiet", "origin", `+${source}:${ref}`], { cwd: clone, env: authEnv });
    if (fetched.code !== 0) return fail(fetchFailure(fetched, opts.token));
    const tip = await git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd: clone });
    if (tip.code !== 0 || !SHA.test(tip.stdout)) return fail("Inspa downloaded the branch but could not read its newest commit. Try again.");

    const branch = localBranchOf(link, info);
    const notes: string[] = [];
    let folder: string;
    if (opts.mode === "checkout") {
      // 3a. The designer asked for their own checkout: only when nothing in it would be lost.
      if (await isDirty(clone))
        return fail(`${clone} has changes that are not committed. Inspa will not touch them: open the pull request in a separate folder instead.`);
      onStep({ phase: "checkout", text: `Switching ${path.basename(clone)} to the pull request` });
      const co = await git(["checkout", "-B", branch, ref], { cwd: clone });
      if (co.code !== 0) return fail("Inspa could not switch the project to this branch. Open the pull request in a separate folder instead.");
      folder = clone;
    } else {
      // 3b. Default: a worktree of its own under the app's data folder. The designer's checkout is never changed.
      folder = worktreePath(link, info, env);
      if (place?.state === "worktree") {
        onStep({ phase: "worktree", text: "Updating the pull request's folder" });
        // Never reset: a fast-forward only, so the designer's unsent work there is kept.
        const ff = await git(["merge", "--ff-only", "--quiet", ref], { cwd: folder });
        if (ff.code !== 0)
          notes.push(
            "This pull request's folder has work of yours that is not handed off, so Inspa kept it as it was instead of moving it to the newest commit.",
          );
      } else {
        onStep({ phase: "worktree", text: "Making a folder for the pull request" });
        // Nothing is ever removed here: `place` said the path is free (absent, or an empty folder).
        mkdirSync(path.dirname(folder), { recursive: true, mode: 0o700 });
        await git(["worktree", "prune"], { cwd: clone });
        const add = await git(["worktree", "add", "--quiet", "-B", branch, folder, ref], { cwd: clone });
        if (add.code !== 0)
          return fail(
            "Inspa could not make a folder for this pull request. Try again, and if it keeps happening, show the details to a developer on the team.",
          );
      }
    }

    // 4. What a hand-off needs: where the PR's branch is and whether Inspa can push to it.
    const pushTo = !info.canPush || !info.branch ? "none" : info.fork ? `https://github.com/${info.headRepo}.git` : "origin";
    const setConfig = async (key: string, value: string | null) => {
      if (value === null) await git(["config", "--unset", `branch.${branch}.${key}`], { cwd: clone });
      else await git(["config", `branch.${branch}.${key}`, value], { cwd: clone });
    };
    await setConfig("inspaPullRequest", info.url);
    await setConfig("inspaPushTo", pushTo);
    await setConfig("inspaPushBranch", info.branch);
    await setConfig("inspaBaseBranch", info.baseBranch);
    if (pushTo === "none" && info.fork)
      notes.push("This pull request comes from a fork Inspa can't push to, so a hand-off goes on a new branch of the repository instead.");

    const head = await git(["rev-parse", "HEAD"], { cwd: folder });
    const sha = head.stdout;
    const expected = link.headSha ?? null;
    const moved = !!expected && sha !== expected;
    // What the person confirmed is pinned: the page sends the commit its confirmation showed.
    const confirmed = link.confirmedSha ?? null;
    const changed = !!confirmed && tip.stdout !== confirmed;
    if (changed) {
      notes.unshift(
        `This pull request changed after you confirmed it: the confirmation showed commit ${short(confirmed)}, and GitHub now has ${short(tip.stdout)}. Nothing has been installed or run yet.`,
      );
    } else if (moved && sha === tip.stdout)
      notes.unshift(`This pull request has new commits since the link was made: Inspa opened the newest one (${short(sha)}).`);
    else if (moved) notes.unshift(`This folder is at ${short(sha)}, not the commit the link named (${short(expected!)}).`);
    else if (!confirmed && !expected) {
      // No commit could be shown beforehand (GitHub was not asked or did not answer): say which one came,
      // before anything of it runs.
      notes.unshift(
        `The confirmation could not show which commit this is${info.checked ? "" : ", because Inspa could not check with GitHub"}. Inspa downloaded commit ${short(tip.stdout)}. Nothing has been installed or run yet.`,
      );
    }
    const done: PullStep = { phase: "done", text: "Ready", path: folder, sha, moved, ...(notes.length ? { notes } : {}) };
    onStep(done);
    return done;
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}
