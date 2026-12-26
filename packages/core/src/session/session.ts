/**
 * Sessions (#204): a designer's chain of edits as numbered checkpoints, with
 * undo / redo / goTo, per-step diffs, and "drop a step".
 *
 *   const s = await createSession(root, { name: "Invoice polish" }); // checkpoint 0 = start state
 *   await agent.run(...);  await checkpoint(s, { kind: "prompt", prompt });  // 1
 *   await agent.run(...);  await checkpoint(s, { kind: "prompt", prompt });  // 2
 *   await undo(s);          // working tree back to checkpoint 1
 *   await dropStep(s, 1);   // later checkpoints rebuilt without step 1
 *
 * Storage: every checkpoint is a git commit of the whole working tree under `root`
 * (tracked + untracked, minus ignored files), built with a temporary index
 * (`GIT_INDEX_FILE`) and `git commit-tree`. Checkpoint 0 is the working tree when the
 * session started, and its parent is the base commit (HEAD at that moment). The
 * private ref `refs/inspa/sessions/<id>` points at the newest checkpoint so the
 * commits survive `git gc`. HEAD, the user's index, branches and stashes are never
 * touched. Metadata (prompts, kinds, the current position) lives in
 * `<root>/.inspa/sessions/<id>.json`, which `.inspa/` already ignores.
 *
 * Moving between checkpoints rewrites only the files that differ, and refuses
 * ({@link SessionConflictError}) when any of them was edited by hand since the
 * current checkpoint, so it never clobbers the designer's own work. All git calls
 * go through `spawn` with argument arrays (no shell), so paths with spaces are safe.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rename, rm, rmdir, stat, utimes, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { stepsTaken, type StepCheck } from "@inspa/protocol";
import { buildFileDiff, MAX_DIFF_FILE_BYTES, MAX_DIFF_FILES, type FileDiff } from "../edit/diff.js";
import { writeFileAtomic } from "../atomic-write.js";
import { DRAFTS_PATH } from "../design-workspace.js";
import { ensureScratchDir } from "../scratch.js";
import { repoPaths } from "../edit/git.js";
import { threeWay } from "../agent/scheduler.js";
import { onlyAddsClass, undoWords } from "./undo-words.js";
import { isEditRunning } from "../edit/run.js";
import { changedParts } from "../guardrails/shared-parts.js";
import type { BehaviourChange } from "../guardrails/visual-only.js";
import type { AgentUsage } from "@inspa/agents";
import type { EditTiming } from "../edit/timing.js";

export type CheckpointKind =
  | "prompt"
  | "inspector"
  | "variant"
  | "manual"
  | "text"
  | "move"
  | "tokens"
  | "insert"
  | "swap"
  | "duplicate"
  | "delete"
  | "component"
  | "revert"
  /** An explore pick (#1196, PF-Explore › "It remembers"): a step that records the pick and changes no file. */
  | "pick";

/**
 * Who made a step (#141): `@inspa/protocol`'s `StepAuthor` (history.ts), the run record's `author`. Written out here
 * until core can depend on @inspa/protocol (the tarball packing order in scripts/compat/packages.mjs packs core
 * first; see #141); the protocol schema is what the API answers are checked against.
 */
export interface CheckpointAuthor {
  /** Who asked: the host's git `user.name` until Cloud identities exist. */
  person?: string;
  /** The adapter that ran (`claude`, `openai`, `cursor`, `fake`, or an outside agent's MCP client); none for a direct write. */
  agent?: string;
  model?: string;
}

/** The vote behind a picked option (#141): `@inspa/protocol`'s `StepVote`. The pick got `votes` of the `of` votes cast. */
export interface CheckpointVote {
  votes: number;
  of: number;
  url?: string;
}

export interface CheckpointInput {
  kind: CheckpointKind;
  /** The designer's prompt, for `prompt` / `variant` checkpoints (a description of the change for `text`). */
  prompt?: string;
  /** Source location the edit targeted, e.g. `src/App.tsx:12`. */
  src?: string;
  component?: string;
  /** Multi-select (#257, #277): the other elements the same edit ran on, besides `src`. */
  also?: Array<{ src: string; component?: string }>;
  /** Select matching (#445): how many elements the edit covered, when more than its sources. */
  count?: number;
  summary?: string;
  /** The app route the designer was on when the step was made (#264), e.g. `/invoices?state=empty`. */
  route?: string;
  /**
   * #524: the model the agent ran on for this step (`default` = the provider's default). Kept for steps saved
   * before `author` (#141): read the model with {@link stepAuthor}, which falls back to it.
   */
  model?: string;
  /**
   * Credit (#141): who asked for the step and which agent made it, the run record's `author`. The session fills
   * `person` (the host's git `user.name`) when the caller leaves it out; `agent` is the adapter that ran, and
   * absent for a direct write. Steps saved before #141 have none.
   */
  author?: CheckpointAuthor;
  /** The vote behind a picked option, when the Cloud vote attached one (#141). */
  vote?: CheckpointVote;
  /** #524: how long the agent took for this step, in ms. */
  elapsedMs?: number;
  /**
   * What the agent run(s) behind this step cost (#995): tokens, and dollars where the provider
   * reports them. Persisted with the step for History to show later. Absent for non-agent steps.
   */
  usage?: AgentUsage;
  /**
   * Direct write (#1373): the step came from a typed request that Inspa wrote itself, with no
   * agent. History says "Direct write" where an agent step names its model.
   */
  direct?: true;
  /**
   * Visual only (#239): the step's change touches logic, not only classNames, styles, tokens and JSX structure,
   * as `guardrails/visual-only.ts` read it when the step was made. The hand-off PR flags it "Behaviour change".
   */
  behaviourChange?: BehaviourChange;
  /**
   * The check pass (#444, RN-11/RN-12): what the step landed with, when it ran: the last look (findings, on-system
   * score), the failed first one when the agent was sent back once, and `marked` when it still fails. History shows it.
   */
  check?: StepCheck;
  /**
   * Where the edit's time went (#1372): queued, agent started, first tool call, first write,
   * agent finished, step recorded, hot reload seen, and the model and mode. See ../edit/timing.ts.
   */
  timing?: EditTiming;
  /** #879: the run (edit job) that made the step. A run's steps are one prompt turn in History (`turns.ts`). */
  runId?: string;
  /** The pull request comment the step fixes (`ReviewComment.id`). */
  review?: string;
  /** Every page the step's change shows on (`changedParts`), filled in when it is recorded. */
  pages?: string[];
  /** #879: a `revert` step: the steps it took back, so History marks those changes reverted. */
  reverts?: number[];
  /**
   * A `revert` step Inspa adds by itself when a change is made after an undo, so what was undone stays in the history:
   * the files are as they were at this earlier step. It is no one's change, and History does not list it.
   */
  back?: number;
  /** Copied from another design (Compare): the times of the steps it is, and of this design's own that it took the place of. */
  copied?: { at: string[]; over: string[] };
  /** Add to app: what still only looks as if it works, for the pull request to list. */
  pretend?: Array<{ what: string; why?: string }>;
}

export interface Checkpoint extends CheckpointInput {
  /** Commit id of this checkpoint (a commit on `refs/inspa/sessions/<id>`). */
  sha: string;
  /** ISO timestamp. */
  at: string;
  /** Starred change (#1378): the designer's one-line reason. Shown on the session's card. */
  star?: string;
}

/**
 * The session's last handoff (#1378), recorded by {@link recordHandoff}. The session's status
 * (Draft, In review, Approved, Shipped) is read from it and from the PR's state, never typed.
 */
export interface SessionHandoffRecord {
  /** The handoff branch, e.g. `inspa/invoice-polish`. */
  branch: string;
  /** The draft PR, when `gh` opened one. */
  prUrl?: string;
  /** The PR's number, read from `prUrl`. */
  prNumber?: number;
  /** The step the session was at when it was handed off. */
  step: number;
  /** That step's checkpoint commit: the session changed since the handoff when it is no longer the current one. */
  sha: string;
  /** ISO timestamp. */
  at: string;
}

export interface Session {
  id: string;
  name: string;
  /** Absolute project root. */
  root: string;
  /** HEAD when the session started; checkpoint 0's parent. */
  base: string;
  /** The private ref holding the checkpoints. */
  ref: string;
  createdAt: string;
  /** Index of the checkpoint the working tree is at. */
  cur: number;
  /** Checkpoint 0 is the start state; later ones are the designer's steps. */
  checkpoints: Checkpoint[];
  /** Fork session (#493): the session and step this one was forked from. */
  forkedFrom?: { id: string; step: number };
  /** When the canvas last switched to this session (#493); a restart resumes the most recent one. */
  activeAt?: string;
  /** The last handoff of this session (#1378); absent = never handed off (a draft). */
  handoff?: SessionHandoffRecord;
  /** Edits whose agent ran and changed no file (#1701), newest last, at most `MAX_UNCHANGED_EDITS`. */
  unchanged?: UnchangedEdit[];
  /**
   * #879: runs held for approval (#142, a behaviour change) that the designer skipped. Rejecting drops the held ref,
   * so this is what History still knows of them: the change shows "skipped", with "Run it now".
   */
  skipped?: SkippedRun[];
  /** A design (designs.ts): the session has its own git worktree, detached at `base`, and `root` is the app inside it. */
  design?: DesignInfo;
}

/** What makes a session a design. */
export interface DesignInfo {
  /** Names its worktree and its branch; kept when the design is renamed. */
  slug: string;
  /** `inspa/<slug>`: holds the design's current step until it is handed off, then what was handed off. */
  branch: string;
  /** The user's branch it started from, which its pull request targets and it updates from. */
  baseRef: string;
  /** The pages picked for it; none: all of them. */
  pages?: string[];
  /** Made ahead for the first change, and nothing is in it yet: no list has it and it has no branch, until {@link useSpare}. */
  spare?: true;
  /** The project's library: its components and styles are changed here, apart from every design. One per project. */
  library?: true;
}

/** A held run the designer skipped (#879), as History lists it. */
export interface SkippedRun {
  /** The run (edit job) id: the turn it belongs to. */
  runId: string;
  /** When it was skipped (ISO). */
  at: string;
  prompt: string;
  summary?: string;
  /** Why it was held (`behaviour`, `files`, …). */
  reasons: string[];
  /** The behaviour change's reasons, when that was why. */
  behaviour?: string[];
  files: string[];
  src?: string;
  component?: string;
  route?: string;
  author?: CheckpointAuthor;
}

/** How many skipped runs a session keeps. */
export const MAX_SKIPPED_RUNS = 50;

/**
 * An edit whose agent ran and changed no file (#1701). It makes no step (there is nothing to undo), so
 * its timing is kept here: where the time of an edit that came to nothing went is worth knowing too.
 */
export interface UnchangedEdit {
  /** ISO timestamp of when it was noted. */
  at: string;
  prompt?: string;
  summary?: string;
  timing: EditTiming;
}

/** How many unchanged edits a session keeps. */
export const MAX_UNCHANGED_EDITS = 20;

/** Thrown when a session operation would overwrite hand edits, or a drop can't be applied. */
export class SessionConflictError extends Error {
  readonly files: string[];
  constructor(files: string[], message?: string) {
    super(message ?? `${files.join(", ")} changed by hand since the current checkpoint. ` + `Checkpoint or revert them first; nothing was changed.`);
    this.name = "SessionConflictError";
    this.files = files;
  }
}

/** Where Inspa keeps its private git refs. */
export const SESSION_REF_ROOT = "refs/inspa/";
export const SESSION_REF_PREFIX = "refs/inspa/sessions/";
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const IDENTITY = {
  GIT_AUTHOR_NAME: "Inspa",
  GIT_AUTHOR_EMAIL: "inspa@localhost",
  GIT_COMMITTER_NAME: "Inspa",
  GIT_COMMITTER_EMAIL: "inspa@localhost",
};

interface GitOpts {
  env?: Record<string, string>;
  input?: string | Buffer;
  /** Exit codes that count as success (default [0]). */
  ok?: number[];
}

function git(cwd: string, args: string[], opts: GitOpts = {}): Promise<{ code: number; out: Buffer; err: string }> {
  return new Promise((done, fail) => {
    // core.splitIndex=false: temporary index files must be self-contained so they can be cached (#657);
    // core.untrackedCache=false: no directory-mtime cache carried along in a reused index copy.
    const child = spawn("git", ["-c", "core.quotepath=off", "-c", "core.splitIndex=false", "-c", "core.untrackedCache=false", ...args], {
      cwd,
      env: { ...process.env, ...opts.env },
      stdio: [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on("data", (d: Buffer) => out.push(d));
    child.stderr?.on("data", (d: Buffer) => err.push(d));
    child.on("error", (e) => fail(new Error(`Could not run git: ${e.message}`)));
    child.on("close", (code) => {
      const res = { code: code ?? -1, out: Buffer.concat(out), err: Buffer.concat(err).toString().trim() };
      if ((opts.ok ?? [0]).includes(res.code)) done(res);
      else fail(new Error(`git ${args[0]} failed: ${res.err}`));
    });
    if (opts.input !== undefined && child.stdin) {
      child.stdin.on("error", () => undefined); // surfaced via the exit code instead
      child.stdin.end(opts.input);
    }
  });
}

async function gitText(cwd: string, args: string[], opts?: GitOpts): Promise<string> {
  return (await git(cwd, args, opts)).out.toString().trim();
}

interface Repo {
  /** Repo top level (cwd for path-based git commands). */
  top: string;
  /** `root` relative to `top`, forward slashes, "" or ending in "/". */
  prefix: string;
}

/** One cached `rev-parse` per root (#657), instead of two spawns per session operation. */
async function repoOf(root: string): Promise<Repo> {
  try {
    return await repoPaths(root);
  } catch (e) {
    throw new Error(`git rev-parse failed: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
}

/** Run `fn` with a fresh temporary index file; the user's index is never used. */
async function withTempIndex<T>(fn: (env: Record<string, string>) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "inspa-session-"));
  try {
    return await fn({ GIT_INDEX_FILE: join(dir, "index") });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Index files git wrote for trees this process built, and the trees of the checkpoint commits it
 * made (#657). The next checkpoint (or the hand-edit check before undo/redo) starts from the
 * current checkpoint's tree: copying its cached index into the temporary index file replaces a
 * `git read-tree` spawn, and the index's stat data lets `git add` skip re-hashing unchanged files.
 * Git trusts an entry's stat data only when the file is older than the index file itself ("racy
 * git"), so the copy gets the original index's mtime back, floored to the second: an entry that was
 * racy against the original stays racy and is content-checked, which catches a same-size hand edit
 * made in the same timestamp tick as the checkpoint (coarse mtimes, git built without USE_NSEC).
 */
interface CachedIndex {
  bytes: Buffer;
  /** Original index file's mtime, whole seconds since the epoch. */
  mtime: number;
}
const indexByTree = new Map<string, CachedIndex>();
const treeByCommit = new Map<string, string>();
const INDEX_CACHE_MAX = 16;
const COMMIT_CACHE_MAX = 1024;

function remember<V>(map: Map<string, V>, key: string, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value!);
}

/** Tree id of the working tree under `root`, on top of `parent`'s tree for everything else. */
async function worktreeTree(root: string, parent: string): Promise<string> {
  const { top } = await repoOf(root);
  return withTempIndex(async (env) => {
    const parentTree = treeByCommit.get(`${top}\0${parent}`);
    const cached = parentTree === undefined ? undefined : indexByTree.get(`${top}\0${parentTree}`);
    if (cached) {
      await writeFile(env.GIT_INDEX_FILE!, cached.bytes);
      await utimes(env.GIT_INDEX_FILE!, cached.mtime, cached.mtime);
    } else await git(root, ["read-tree", parent], { env });
    // Drafts (prototype screens and component proposals, #28) are committed files in `inspa/drafts/`,
    // so this covers them too; nothing under the git-ignored `.inspa/` is ever added.
    await git(root, ["add", "-A", "--", "."], { env });
    const after = await readFile(env.GIT_INDEX_FILE!).catch(() => undefined);
    // `git add` leaves an index it didn't change untouched: the bytes we wrote for `parentTree`
    // still describe exactly that tree, so no `write-tree` is needed (no hand edits, the common case).
    if (cached && after?.equals(cached.bytes)) return parentTree!;
    const tree = await gitText(root, ["write-tree"], { env });
    const [bytes, info] = await Promise.all([readFile(env.GIT_INDEX_FILE!).catch(() => undefined), stat(env.GIT_INDEX_FILE!).catch(() => undefined)]);
    if (bytes && info) remember(indexByTree, `${top}\0${tree}`, { bytes, mtime: Math.floor(info.mtimeMs / 1000) }, INDEX_CACHE_MAX);
    return tree;
  });
}

async function commitTree(cwd: string, tree: string, parent: string, message: string): Promise<string> {
  const sha = await gitText(cwd, ["commit-tree", tree, "-p", parent], { env: IDENTITY, input: message + "\n" });
  remember(treeByCommit, `${(await repoOf(cwd)).top}\0${sha}`, tree, COMMIT_CACHE_MAX);
  return sha;
}

interface Change {
  /** Top-relative path. */
  path: string;
  status: string;
  /** Mode and blob id on the `b` side (`000000` / all zeros when deleted). */
  mode: string;
  sha: string;
}

const changesCache = new Map<string, Change[]>();
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;

/** Files under the repo prefix that differ between two commits/trees. */
async function changes(repo: Repo, a: string, b: string): Promise<Change[]> {
  if (a === b) return [];
  // A checkpoint against the working tree's tree: equal trees (no hand edits) need no diff-tree (#657).
  const treeOf = (x: string) => treeByCommit.get(`${repo.top}\0${x}`) ?? x;
  if (treeOf(a) === treeOf(b)) return [];
  const cacheable = COMMIT_SHA_RE.test(a) && COMMIT_SHA_RE.test(b);
  const key = cacheable ? `${repo.top}\0${repo.prefix}\0${a}\0${b}` : "";
  if (cacheable) {
    const hit = changesCache.get(key);
    if (hit) return hit;
  }
  // Raw output (`:<mode a> <mode b> <sha a> <sha b> <status>\0<path>\0`) carries the new side's
  // mode and blob id, so writeFromCommit needs no `ls-tree` of the whole commit (#657).
  const raw = (await git(repo.top, ["diff-tree", "-r", "-z", "--no-renames", "--raw", "--no-abbrev", a, b])).out.toString();
  const parts = raw.split("\0");
  const out: Change[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, mode = "", , sha = "", status = ""] = (parts[i] ?? "").split(" ");
    const path = parts[i + 1];
    if (status && path && path.startsWith(repo.prefix)) out.push({ status: status.charAt(0), path, mode, sha });
  }
  if (cacheable) remember(changesCache, key, out, COMMIT_CACHE_MAX);
  return out;
}

const rel = (repo: Repo, p: string) => p.slice(repo.prefix.length);

/**
 * Write `files` (top-relative, from {@link changes} into `to`) as they are in commit `to`, each regular file in one atomic
 * rename (#298, #280). `git checkout-index -f` unlinks the file, creates it empty and then
 * writes it: the app's Vite dev server can read it in between (undo → an empty module), and its
 * watcher may drop the follow-up event, so the app stays blank until the file changes again.
 * Content goes through the repo's checkout filters (eol, smudge) like checkout-index does.
 * Symlinks and submodules, which can't be renamed into place this way, still use checkout-index.
 */
async function writeFromCommit(repo: Repo, to: string, files: Change[]): Promise<void> {
  const other: string[] = [];
  for (const { path, mode, sha } of files) {
    if ((mode !== "100644" && mode !== "100755") || !/^[0-9a-f]+$/.test(sha) || /^0+$/.test(sha)) {
      other.push(path);
      continue;
    }
    const abs = join(repo.top, path);
    // Keep LF files as LF on Windows when system `core.autocrlf=true`: git's `--filters` would otherwise turn
    // an LF file into CRLF on undo/redo/revert even though it was LF on disk before the edit.
    const existing = await readFile(abs).catch(() => undefined);
    const keepLf = existing !== undefined && existing.includes(0x0a) && !existing.includes(0x0d) && !existing.includes(0x00);
    const catArgs = keepLf ? ["-c", "core.autocrlf=false", "cat-file", "--filters", `--path=${path}`, sha] : ["cat-file", "--filters", `--path=${path}`, sha];
    const content = (await git(repo.top, catArgs)).out;
    await mkdir(dirname(abs), { recursive: true });
    // Keep the file's own permission bits; only the executable bit follows the tree.
    const had = await stat(abs).then(
      (st) => st.mode & 0o7777,
      () => undefined,
    );
    const perm = mode === "100755" ? (had ?? 0o644) | 0o111 : had === undefined ? undefined : had & ~0o111;
    await writeFileAtomic(abs, content, undefined, perm);
  }
  if (other.length) {
    await withTempIndex(async (env) => {
      await git(repo.top, ["read-tree", to], { env });
      await git(repo.top, ["checkout-index", "-f", "-z", "--stdin"], { env, input: other.join("\0") + "\0" });
    });
  }
}

/**
 * Move the working tree from commit `from` to commit `to`, rewriting only the files
 * that differ. Refuses (no file written) when one of them differs from `from`, unless it is as `to` has it already.
 */
async function moveWorktree(s: Session, repo: Repo, from: string, to: string): Promise<void> {
  const todo = await changes(repo, from, to);
  if (todo.length === 0) return;
  const now = await worktreeTree(s.root, from);
  const off = new Set((await changes(repo, now, to)).map((c) => c.path));
  const dirty = new Set((await changes(repo, from, now)).map((c) => c.path).filter((f) => off.has(f)));
  const conflicts = todo.filter((c) => dirty.has(c.path)).map((c) => rel(repo, c.path));
  if (conflicts.length) throw new SessionConflictError(conflicts.sort());

  await writeChanges(s.root, repo, to, todo);
}

/**
 * Writes the files under `root` that differ between two trees as they are in `to`, with no look at what is there now:
 * the caller knows. Exported for put-in-app.ts, which works on the user's own folder.
 */
export async function writeDifference(root: string, from: string, to: string): Promise<void> {
  const repo = await repoOf(root);
  await writeChanges(root, repo, to, await changes(repo, from, to));
}

async function writeChanges(root: string, repo: Repo, to: string, todo: Change[]): Promise<void> {
  const write = todo.filter((c) => c.status !== "D");
  if (write.length) await writeFromCommit(repo, to, write);
  const rootAbs = resolve(root);
  for (const c of todo.filter((c) => c.status === "D")) {
    const abs = join(repo.top, c.path);
    await rm(abs, { force: true });
    // Remove directories the deletion left empty, up to (not including) the root.
    for (let d = dirname(abs); resolve(d).startsWith(rootAbs) && resolve(d) !== rootAbs; d = dirname(d)) {
      try {
        await rmdir(d);
      } catch {
        break;
      }
    }
  }
}

function sessionsDir(root: string): string {
  return join(resolve(root), ".inspa", "sessions");
}

/**
 * Step listeners (#12): told after a step is added to a session and saved (`checkpoint`, `checkpointAs`, `applyStep`,
 * `revertSteps`, and the `manual` step those two record first, and `recordCheckpoint`: a run landing on the session), with the session and the new step's number. The
 * daemon publishes `step.added` from here. Moves through History (`goTo`, `dropStep`, `switchSession`) are not
 * reported: their caller knows which files they changed. A listener that throws never fails the step.
 */
const stepListeners = new Set<(s: Session, n: number) => void>();

/** Listen for steps added to any session ({@link stepListeners}). Returns the unsubscribe. */
export function onStepAdded(listener: (s: Session, n: number) => void): () => void {
  stepListeners.add(listener);
  return () => void stepListeners.delete(listener);
}

function stepAdded(s: Session, n: number): void {
  for (const listener of [...stepListeners]) {
    try {
      listener(s, n);
    } catch {
      /* a listener's bug never fails the step */
    }
  }
}

/** Saves in flight per session file: a save waits for the one before it (they share one temp file). */
const saving = new Map<string, Promise<void>>();

async function save(s: Session): Promise<void> {
  await ensureScratchDir(s.root);
  const dir = sessionsDir(s.root);
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${s.id}.json`);
  // A step's timing can be updated (#1372: the hot reload was seen) while another save is writing.
  const write = async () => {
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(s, null, 2) + "\n", "utf8");
    await rename(tmp, file);
  };
  const next = (saving.get(file) ?? Promise.resolve()).catch(() => undefined).then(write);
  saving.set(file, next);
  try {
    await next;
  } finally {
    if (saving.get(file) === next) saving.delete(file);
  }
  if (s.design && !s.design.spare && !s.handoff) {
    const sha = shaOf(s.checkpoints, s.cur);
    if (branchAt.get(s) === sha) return;
    // `git branch -f` refuses (128) a branch that is checked out somewhere, so it never moves under the user's files.
    await git(s.root, ["branch", "--no-track", "-f", s.design.branch, sha], { ok: [0, 128] });
    branchAt.set(s, sha);
  }
}

/** The step each design's branch was last moved to. */
const branchAt = new WeakMap<Session, string>();

const hostPersonCache = new Map<string, { value: string | undefined; until: number }>();
const HOST_PERSON_TTL_MS = 30_000;

/**
 * The person a step is credited to (#141): the host's git `user.name` in `root` (repo, then global config), until
 * Cloud identities exist. Undefined when none is set.
 */
export async function hostPerson(root: string): Promise<string | undefined> {
  const key = resolve(root);
  const hit = hostPersonCache.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  let value: string | undefined;
  try {
    value = (await gitText(root, ["config", "user.name"])) || undefined;
  } catch {
    value = undefined; // not set: git config exits 1
  }
  hostPersonCache.set(key, { value, until: Date.now() + HOST_PERSON_TTL_MS });
  return value;
}

/** The credit of the steps recorded inside {@link creditStepsTo}. */
const stepCredit = new AsyncLocalStorage<CheckpointAuthor>();

/**
 * Run `fn` so that every step it records without naming a person is credited to `author` instead of the host (#198:
 * a guest's direct edit, applied by the host's daemon, never carries the host's git identity). A `manual` step ("Edits
 * made outside Inspa", the host's own hand edits recorded first) keeps the host's credit.
 */
export function creditStepsTo<T>(author: CheckpointAuthor, fn: () => T): T {
  return stepCredit.run(author, fn);
}

/** `input` with `author.person` filled from {@link creditStepsTo}, else the host, when the caller did not name one. */
async function credited(root: string, input: CheckpointInput): Promise<CheckpointInput> {
  if (input.author?.person) return input;
  const scoped = input.kind === "manual" ? undefined : stepCredit.getStore();
  if (scoped?.person) return { ...input, author: { ...scoped, ...input.author, person: scoped.person } };
  const person = await hostPerson(root);
  return person ? { ...input, author: { ...input.author, person } } : input;
}

/**
 * A step's credit (#141): its `author`, with the model read from the older top-level `model` for steps saved
 * before `author` existed. Undefined when the step names nobody.
 */
export function stepAuthor(c: Pick<CheckpointInput, "author" | "model">): CheckpointAuthor | undefined {
  const model = c.author?.model ?? c.model;
  const out: CheckpointAuthor = { ...c.author, ...(model ? { model } : {}) };
  return Object.keys(out).length ? out : undefined;
}

function message(n: number, c: CheckpointInput): string {
  const what = c.summary ?? c.prompt ?? "";
  return `inspa checkpoint ${n}: ${c.kind}${what ? ` - ${what}` : ""}`;
}

function newId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${slug || "session"}-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
}

/** Start a session in `root`. Checkpoint 0 records the current working tree. */
export async function createSession(root: string, opts: { name: string; design?: DesignInfo }): Promise<Session> {
  const abs = resolve(root);
  let base: string;
  try {
    base = await gitText(abs, ["rev-parse", "--verify", "HEAD^{commit}"]);
  } catch {
    throw new Error(`Can't start a session in ${abs}: it needs a git repo with at least one commit.`);
  }
  const id = newId(opts.name);
  const ref = SESSION_REF_PREFIX + id;
  const start: CheckpointInput = { kind: "manual", summary: "Session start" };
  const sha = await commitTree(abs, await worktreeTree(abs, base), base, message(0, start));
  await git(abs, ["update-ref", ref, sha]);
  const s: Session = {
    id,
    name: opts.name,
    root: abs,
    base,
    ref,
    createdAt: new Date().toISOString(),
    cur: 0,
    checkpoints: [{ ...start, sha, at: new Date().toISOString() }],
    ...(opts.design ? { design: opts.design } : {}),
  };
  await save(s);
  return s;
}

/**
 * A design made ahead ({@link DesignInfo.spare}) becomes a real one named `name`. It starts from its files as they are now:
 * what the app's own build wrote while it waited is not a change.
 */
export async function useSpare(s: Session, name: string): Promise<void> {
  if (!s.design?.spare || s.checkpoints.length > 1) throw new Error(`${s.name} is in use already`);
  const start = s.checkpoints[0]!;
  const sha = await commitTree(s.root, await worktreeTree(s.root, s.base), s.base, message(0, start));
  await git(s.root, ["update-ref", s.ref, sha]);
  const at = new Date().toISOString();
  s.checkpoints = [{ ...start, sha, at }];
  s.createdAt = at;
  s.name = name;
  delete s.design.spare;
  await save(s);
}

/**
 * A copy of a design in `root`, a clean worktree at its base: the same steps up to the current one, and the same files,
 * edits that are not a step yet included. The source is only read.
 */
export async function copyDesign(src: Session, root: string, opts: { name: string; design: DesignInfo }): Promise<Session> {
  const id = newId(opts.name);
  const checkpoints = structuredClone(src.checkpoints.slice(0, src.cur + 1));
  const s: Session = {
    id,
    name: opts.name,
    root: resolve(root),
    base: src.base,
    ref: SESSION_REF_PREFIX + id,
    createdAt: new Date().toISOString(),
    cur: src.cur,
    checkpoints,
    forkedFrom: { id: src.id, step: src.cur },
    design: opts.design,
  };
  const now = shaOf(checkpoints, s.cur);
  await moveWorktree(s, await repoOf(s.root), s.base, await worktreeTree(src.root, now));
  await git(s.root, ["update-ref", s.ref, now]);
  await save(s);
  return s;
}

/**
 * Put a design's steps on `tip`, a newer commit of its base branch: every step is merged with it, and the design's files
 * and HEAD follow. Returns the files that changed. When a step and the new commits changed the same lines it throws
 * {@link SessionConflictError} naming the files, and nothing changes.
 */
export async function rebaseDesign(s: Session, tip: string): Promise<string[]> {
  if (isEditRunning(s.root)) throw new SessionBusyError();
  const { top, prefix } = await repoOf(s.root);
  const rebuilt: Checkpoint[] = [];
  const live = new Set(liveSteps(s));
  for (const [n, c] of s.checkpoints.entries()) {
    const merged = await threeWay(top, s.base, c.sha, tip);
    if ("conflict" in merged) {
      if (n > s.cur) break; // undone: it is not in the design
      if (n && !live.has(n)) {
        // Undone, with changes made since: it keeps its place, and is empty.
        const before = rebuilt[n - 1]!.sha;
        rebuilt.push({ ...c, sha: await commitTree(top, await gitText(top, ["rev-parse", `${before}^{tree}`]), before, message(n, c)) });
        continue;
      }
      const files = [...new Set(merged.conflict)].map((p) => (p.startsWith(prefix) ? p.slice(prefix.length) : p)).sort();
      throw new SessionConflictError(files, `The new commits and this design both changed ${files.join(", ")} in the same place. Nothing was changed.`);
    }
    rebuilt.push({ ...c, sha: await commitTree(top, merged.tree, rebuilt[n - 1]?.sha ?? tip, message(n, c)) });
  }
  // The whole repository, not only the app's folder: the new commits may change a package next to it.
  const whole = { top, prefix: "" };
  const [from, to] = [shaOf(s.checkpoints, s.cur), shaOf(rebuilt, s.cur)];
  const files = (await changes(whole, from, to)).map((c) => (c.path.startsWith(prefix) ? c.path.slice(prefix.length) : c.path));
  await moveWorktree(s, whole, from, to);
  await git(top, ["update-ref", "--no-deref", "HEAD", tip]);
  await git(top, ["read-tree", tip]); // the worktree's own index
  await git(top, ["update-ref", s.ref, shaOf(rebuilt, rebuilt.length - 1)]);
  s.base = tip;
  s.checkpoints = rebuilt;
  await save(s);
  return files.sort();
}

/** Load a session saved by {@link createSession}. Throws when it's missing or its ref is gone. */
export async function loadSession(root: string, id: string): Promise<Session> {
  if (!ID_RE.test(id)) throw new Error(`Invalid session id: ${id}`);
  const file = join(sessionsDir(root), `${id}.json`);
  let s: Session;
  try {
    s = JSON.parse(await readFile(file, "utf8")) as Session;
  } catch {
    throw new Error(`No session ${id} in ${resolve(root)}`);
  }
  s.root = resolve(root);
  try {
    await git(s.root, ["rev-parse", "--verify", "--quiet", `${s.ref}^{commit}`]);
  } catch {
    throw new Error(`Session ${id}'s checkpoints (${s.ref}) are missing from the repo.`);
  }
  return s;
}

/** Rename a session (metadata only; checkpoints are untouched). */
export async function renameSession(s: Session, name: string): Promise<void> {
  const clean = name.trim();
  if (!clean) throw new Error("A session name can't be empty");
  s.name = clean.slice(0, 120);
  await save(s);
}

/** Longest reason kept on a starred change (#1378). */
export const MAX_STAR_CHARS = 200;

/**
 * Star step `n` (1..last) with a one-line reason, or remove its star with `null` (#1378).
 * Metadata only: checkpoints and files are untouched.
 */
export async function starStep(s: Session, n: number, reason: string | null): Promise<void> {
  checkIndex(s, n, 1);
  const cp = s.checkpoints[n]!;
  if (reason === null) delete cp.star;
  else {
    const clean = reason.replace(/\s+/g, " ").trim().slice(0, MAX_STAR_CHARS);
    if (!clean) throw new Error("A star needs a one-line reason");
    cp.star = clean;
  }
  await save(s);
}

/** The PR number in a pull request URL (`…/pull/12`), if any. */
export function prNumberOf(url: string): number | undefined {
  const m = /\/pull\/(\d+)(?:[/?#]|$)/.exec(url);
  return m ? Number(m[1]) : undefined;
}

/**
 * Remember that the session was handed off at its current step (#1378): the branch, and the
 * draft PR when one was opened. A later handoff replaces the record. Metadata only.
 */
export async function recordHandoff(s: Session, input: { branch: string; prUrl?: string | null }): Promise<SessionHandoffRecord> {
  const n = input.prUrl ? prNumberOf(input.prUrl) : undefined;
  const record: SessionHandoffRecord = {
    branch: input.branch,
    ...(input.prUrl ? { prUrl: input.prUrl } : {}),
    ...(n !== undefined ? { prNumber: n } : {}),
    step: s.cur,
    sha: shaOf(s.checkpoints, s.cur),
    at: new Date().toISOString(),
  };
  s.handoff = record;
  await save(s);
  return record;
}

/** All sessions saved under `root`, oldest first. */
export async function listSessions(root: string): Promise<Session[]> {
  let names: string[];
  try {
    names = await readdir(sessionsDir(root));
  } catch {
    return [];
  }
  const out: Session[] = [];
  for (const n of names) {
    if (!n.endsWith(".json")) continue;
    try {
      out.push(await loadSession(root, n.slice(0, -5)));
    } catch {
      // Skip unreadable or orphaned metadata rather than failing the whole list.
    }
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * The checkpoints a new one goes after, and the commit it goes on. After an undo that is every checkpoint there is, the
 * undone ones too, and one more that says the files went back to the current one ({@link CheckpointInput.back}): nothing
 * is ever cut off. Changes neither the session nor the files.
 */
async function nextPlace(s: Session): Promise<{ list: Checkpoint[]; parent: string }> {
  const { cur, checkpoints } = s;
  const last = checkpoints.length - 1;
  if (cur >= last) return { list: checkpoints, parent: shaOf(checkpoints, cur) };
  const n = last + 1;
  const input: CheckpointInput = {
    kind: "revert",
    summary: `Went back to step ${cur}`,
    reverts: Array.from({ length: last - cur }, (_, i) => cur + 1 + i),
    back: cur,
  };
  const tree = await gitText(s.root, ["rev-parse", `${shaOf(checkpoints, cur)}^{tree}`]);
  const sha = await commitTree(s.root, tree, shaOf(checkpoints, last), message(n, input));
  return { list: [...checkpoints, { ...input, sha, at: new Date().toISOString() }], parent: sha };
}

/** The number the next recorded step gets. */
export const nextStep = (s: Pick<Session, "cur" | "checkpoints">): number => s.checkpoints.length + (s.cur < s.checkpoints.length - 1 ? 1 : 0);

/** The steps the files are made of now, oldest first: not one that was undone. */
export const liveSteps = (s: Pick<Session, "cur" | "checkpoints">, cur = s.cur): number[] =>
  stepsTaken(
    s.checkpoints.map((c, n) => ({ n, back: c.back })),
    cur,
  );

/**
 * Record the current working tree as a new checkpoint after the current one. After
 * an undo, the undone ones stay before it ({@link nextPlace}). Returns the new checkpoint.
 */
export async function checkpoint(s: Session, step: CheckpointInput): Promise<Checkpoint> {
  const { list, parent } = await nextPlace(s);
  const tree = await worktreeTree(s.root, parent);
  const input = await credited(s.root, await calledRight(s.root, step, parent, tree));
  const n = list.length;
  const sha = await commitTree(s.root, tree, parent, message(n, input));
  await git(s.root, ["update-ref", s.ref, sha]);
  const pages = await stepPages(s.root, parent, sha);
  const cp: Checkpoint = { ...input, ...(pages.length ? { pages } : {}), sha, at: new Date().toISOString() };
  s.checkpoints = [...list, cp];
  s.cur = n;
  await save(s);
  stepAdded(s, n);
  return cp;
}

/** The pages the change from `parent` to `sha` shows on. A step is recorded whether or not they can be told. */
async function stepPages(root: string, parent: string, sha: string): Promise<string[]> {
  const text = await gitText(root, ["diff", "--no-color", "--no-ext-diff", "--no-renames", "--relative", "-U0", parent, sha]).catch(() => "");
  const changes = text.split(/^diff --git /m).flatMap((d) => {
    const file = /^\+\+\+ b\/(.+)$/m.exec(d)?.[1];
    const at = d.indexOf("\n@@");
    return file && at >= 0 ? [{ file, diff: d.slice(at + 1) }] : [];
  });
  return [...new Set(changedParts(root, changes).flatMap((p) => p.pages))];
}

/**
 * Like {@link checkpoint}, but of the working tree with `files` (root-relative) holding the given
 * text instead of what is on disk (null: the file is not there). Nothing on disk changes. For
 * recording, after the fact, a state the tree was in (#1595: the files as someone else saved them
 * before an agent wrote over them). Returns undefined, and records nothing, when that tree is the
 * current checkpoint's.
 */
export async function checkpointAs(s: Session, step: CheckpointInput, files: ReadonlyMap<string, string | null>): Promise<Checkpoint | undefined> {
  const { list, parent } = await nextPlace(s);
  const repo = await repoOf(s.root);
  const onDisk = await worktreeTree(s.root, parent);
  const tree = await withTempIndex(async (env) => {
    await git(repo.top, ["read-tree", onDisk], { env });
    for (const [file, text] of files) {
      const path = repo.prefix + file.replace(/\\/g, "/").replace(/^\.\//, "");
      if (text === null) {
        await git(repo.top, ["update-index", "--force-remove", "--", path], { env });
        continue;
      }
      const blob = await gitText(repo.top, ["hash-object", "-w", "--stdin"], { input: text });
      const mode = /^(\d+) /.exec(await gitText(repo.top, ["ls-files", "-s", "--", path], { env }))?.[1] ?? "100644";
      await git(repo.top, ["update-index", "--add", "--cacheinfo", `${mode},${blob},${path}`], { env });
    }
    return gitText(repo.top, ["write-tree"], { env });
  });
  if (tree === (await gitText(s.root, ["rev-parse", `${parent}^{tree}`]))) return undefined;
  const input = await credited(s.root, await calledRight(s.root, step, parent, tree));
  const n = list.length;
  const sha = await commitTree(s.root, tree, parent, message(n, input));
  await git(s.root, ["update-ref", s.ref, sha]);
  const cp: Checkpoint = { ...input, sha, at: new Date().toISOString() };
  s.checkpoints = [...list, cp];
  s.cur = n;
  await save(s);
  stepAdded(s, n);
  return cp;
}

/** The session's current checkpoint is no longer the one a caller built on (#13): someone recorded a step meanwhile. */
export class SessionMovedError extends Error {
  constructor(
    readonly expected: string,
    readonly actual: string,
  ) {
    super(`The session moved from ${expected} to ${actual} meanwhile.`);
    this.name = "SessionMovedError";
  }
}

/**
 * Record `sha`, a commit made elsewhere, as the next checkpoint after the current one (#13: a run landing on the
 * session, fast-forwarded to its head or merged with `git merge-tree`). Nothing on disk changes: the run wrote its
 * files in place. `parent` is the checkpoint the caller built `sha` on; when the current checkpoint is another one
 * (a step was recorded meanwhile) it throws {@link SessionMovedError} and records nothing, so the caller can build
 * again. Like {@link checkpoint}, after an undo the undone steps stay before it.
 */
export async function recordCheckpoint(s: Session, step: CheckpointInput, sha: string, parent: string): Promise<Checkpoint> {
  const input = await credited(s.root, step);
  const cur = shaOf(s.checkpoints, s.cur);
  if (cur !== parent) throw new SessionMovedError(parent, cur);
  const full = await gitText(s.root, ["rev-parse", "--verify", `${sha}^{commit}`]);
  if (shaOf(s.checkpoints, s.cur) !== parent) throw new SessionMovedError(parent, shaOf(s.checkpoints, s.cur));
  const place = await nextPlace(s);
  if (shaOf(s.checkpoints, s.cur) !== parent) throw new SessionMovedError(parent, shaOf(s.checkpoints, s.cur));
  const n = place.list.length;
  // Made on the current step: after an undo it also goes on the undone ones, so their commits are kept.
  const on =
    place.parent === parent
      ? full
      : await gitText(s.root, ["commit-tree", `${full}^{tree}`, "-p", place.parent, "-p", full], { env: IDENTITY, input: message(n, input) });
  const cp: Checkpoint = { ...input, sha: on, at: new Date().toISOString() };
  s.checkpoints = [...place.list, cp];
  s.cur = n;
  await git(s.root, ["update-ref", s.ref, on]);
  await save(s);
  stepAdded(s, n);
  return cp;
}

/**
 * Add to the timing of the step checkpointed at `at` (#1372): what is only known after the
 * step exists, i.e. when Inspa finished and when the app's hot reload was seen. The step is
 * found by its checkpoint time, which survives drops. False when there is no such timed step.
 */
export async function updateCheckpointTiming(s: Session, at: string, patch: Partial<Pick<EditTiming, "doneMs" | "reloadMs">>): Promise<boolean> {
  const cp = s.checkpoints.find((c, i) => i > 0 && c.at === at);
  if (!cp?.timing) return false;
  cp.timing = { ...cp.timing, ...patch };
  await save(s);
  return true;
}

/** Note an edit whose agent ran and changed no file (#1701), with where its time went. The session's steps are untouched. */
export async function recordUnchangedEdit(s: Session, input: Omit<UnchangedEdit, "at">): Promise<void> {
  const note: UnchangedEdit = {
    at: new Date().toISOString(),
    ...(input.prompt ? { prompt: input.prompt.slice(0, 500) } : {}),
    ...(input.summary ? { summary: input.summary.slice(0, 500) } : {}),
    timing: input.timing,
  };
  s.unchanged = [...(s.unchanged ?? []), note].slice(-MAX_UNCHANGED_EDITS);
  await save(s);
}

/** Note a held run the designer skipped (#879): History lists it as a skipped change of its run's turn. */
export async function recordSkippedRun(s: Session, input: Omit<SkippedRun, "at"> & { at?: string }): Promise<SkippedRun> {
  const clip = (t: string) => t.slice(0, 500);
  const run: SkippedRun = {
    runId: input.runId,
    at: input.at ?? new Date().toISOString(),
    prompt: clip(input.prompt),
    ...(input.summary ? { summary: clip(input.summary) } : {}),
    reasons: input.reasons.slice(0, 20),
    ...(input.behaviour?.length ? { behaviour: input.behaviour.slice(0, 20) } : {}),
    files: input.files.slice(0, 100),
    ...(input.src ? { src: input.src } : {}),
    ...(input.component ? { component: input.component } : {}),
    ...(input.route ? { route: input.route } : {}),
    ...(input.author ? { author: { ...input.author } } : {}),
  };
  s.skipped = [...(s.skipped ?? []), run].slice(-MAX_SKIPPED_RUNS);
  await save(s);
  for (const l of skipListeners) l(s, run);
  return run;
}

const skipListeners = new Set<(s: Session, run: SkippedRun) => void>();
/** Called after a skipped run is recorded (#879), so the daemon can tell the editor's History. Returns the unsubscribe. */
export function onRunSkipped(listener: (s: Session, run: SkippedRun) => void): () => void {
  skipListeners.add(listener);
  return () => skipListeners.delete(listener);
}

function checkIndex(s: Session, n: number, min = 0): void {
  if (!Number.isInteger(n) || n < min || n >= s.checkpoints.length) throw new RangeError(`No checkpoint ${n} (session has 0..${s.checkpoints.length - 1})`);
}

/** Commit id of checkpoint `n` (callers check the range first). */
function shaOf(list: Checkpoint[], n: number): string {
  const c = list[n];
  if (!c) throw new RangeError(`No checkpoint ${n}`);
  return c.sha;
}

/** Bring the working tree to checkpoint `n`. Throws {@link SessionConflictError} on hand edits. */
export async function goTo(s: Session, n: number): Promise<void> {
  checkIndex(s, n);
  if (n === s.cur) return;
  const repo = await repoOf(s.root);
  await moveWorktree(s, repo, shaOf(s.checkpoints, s.cur), shaOf(s.checkpoints, n));
  s.cur = n;
  await save(s);
}

/** What {@link resetToStart} did: the files put back, the ones the session added that were removed, and where the copy of what was discarded is. */
export interface ResetReport {
  restored: string[];
  removed: string[];
  /** The folder (root-relative, under `.inspa/recovered/`) with the files as they were before the reset; none when nothing was discarded. */
  recovered?: string;
}

/**
 * Reset to the session's start (the "main" of Reset to main / Start over): every file goes back to checkpoint 0, whatever
 * took it away from there: the steps, and also the edits that never became a step (a hand edit, a save by the dev
 * server, an agent run outside a step). `goTo(s, 0)` could not: it does nothing at step 0 however much the files differ,
 * and it refuses when a hand edit is in the way. Files the session did not add and that are not in checkpoint 0 (the
 * person's own new files) are left. What is discarded is copied first to `.inspa/recovered/<time>-reset/`, and the
 * session moves to step 0 with its steps kept in History (Redo and a click bring them back).
 */
export async function resetToStart(s: Session): Promise<ResetReport> {
  const repo = await repoOf(s.root);
  const start = shaOf(s.checkpoints, 0);
  const now = await worktreeTree(s.root, start);
  // From the files as they are to the start: M and A are put back from the start, D is a file the start doesn't have.
  const todo = await changes(repo, now, start);
  // The session's own new files may go; any other file the start lacks is the person's.
  const added = new Set((await changes(repo, start, shaOf(s.checkpoints, s.cur))).filter((c) => c.status === "A").map((c) => c.path));
  const put = todo.filter((c) => c.status !== "D");
  const gone = todo.filter((c) => c.status === "D" && added.has(c.path));
  const report: ResetReport = { restored: put.map((c) => rel(repo, c.path)).sort(), removed: gone.map((c) => rel(repo, c.path)).sort() };
  if (put.length || gone.length) {
    // A copy of everything about to change, before anything is written.
    const dir = join(".inspa", "recovered", `${new Date().toISOString().replace(/[:.]/g, "-")}-reset`);
    const copyOf = async (path: string) => {
      const from = join(repo.top, path);
      const bytes = await readFile(from).catch(() => undefined);
      if (bytes === undefined) return;
      const to = join(s.root, dir, rel(repo, path));
      await mkdir(dirname(to), { recursive: true });
      await writeFile(to, bytes);
    };
    await ensureScratchDir(s.root);
    for (const c of [...put, ...gone]) await copyOf(c.path);
    report.recovered = dir.replace(/\\/g, "/");
    if (put.length) await writeFromCommit(repo, start, put);
    const rootAbs = resolve(s.root);
    for (const c of gone) {
      const abs = join(repo.top, c.path);
      await rm(abs, { force: true });
      for (let d = dirname(abs); resolve(d).startsWith(rootAbs) && resolve(d) !== rootAbs; d = dirname(d)) {
        try {
          await rmdir(d);
        } catch {
          break;
        }
      }
    }
  }
  if (s.cur !== 0) {
    s.cur = 0;
    await save(s);
  }
  return report;
}

/** Files that changed without Inspa, recorded before a change of its own: by hand, or by the app itself (a generated file). */
const outside = (c: Checkpoint | undefined) => c?.kind === "manual" && (c.summary === OUTSIDE || c.summary === PICTURE);
const OUTSIDE = "Edits made outside Inspa";
/** What Inspa itself keeps with a prototype once it is made: its picture, and the note that names it. No one's edit. */
const PICTURE = "Kept the prototype's picture";
const KEPT = new RegExp(`(^|/)${DRAFTS_PATH}/[^/]+/(shots/|intent\\.md$)`);
export const keptPicture = (c: Checkpoint): boolean => c.kind === "manual" && c.summary === PICTURE;

/** `step`, called what it is when all that changed since `parent` is what Inspa kept. */
async function calledRight(root: string, step: CheckpointInput, parent: string, tree: string): Promise<CheckpointInput> {
  if (step.kind !== "manual" || step.summary !== OUTSIDE) return step;
  const files = (await gitText(root, ["diff", "--name-only", "--no-renames", parent, tree])).split("\n").filter(Boolean);
  return files.length && files.every((f) => KEPT.test(f)) ? { ...step, summary: PICTURE } : step;
}

/** What Undo takes back: the last change made in Inspa, and the checkpoint before it. Undefined when there is none. */
function lastChange(s: Session): { change: number; to: number; top: boolean } | undefined {
  const live = liveSteps(s);
  if (!live.length) return undefined;
  let i = live.length - 1;
  while (i >= 0 && outside(s.checkpoints[live[i]!])) i--;
  if (i < 0) i = live.length - 1;
  return { change: live[i]!, to: live[i - 1] ?? 0, top: i === live.length - 1 };
}

/** The checkpoint Undo goes to: before the last change made in Inspa. Undefined when there is nothing to undo. */
export const undoTarget = (s: Session): number | undefined => lastChange(s)?.to;

/** The checkpoint Redo goes to: the next change made in Inspa, with what changed outside it right after. Undefined when there is none. */
export function redoTarget(s: Session): number | undefined {
  return redoSteps(s).at(-1);
}

function redoSteps(s: Session): number[] {
  const newest = liveSteps(s, s.checkpoints.length - 1);
  const here = liveSteps(s).at(-1) ?? 0;
  // Gone back to a step that was undone: what came right after it, if anything did.
  const from = here === 0 || newest.includes(here) ? newest.filter((n) => n > here) : [];
  if (!from.length && here !== 0 && !newest.includes(here)) {
    for (let n = here + 1; s.checkpoints[n] && s.checkpoints[n]!.back === undefined; n++) from.push(n);
  }
  let end = from.length ? 1 : 0;
  while (end < from.length && outside(s.checkpoints[from[end]!])) end++;
  return from.slice(0, end);
}

/** What was changed by hand since the current checkpoint, as a step of its own. False when nothing was. */
export async function recordHandEdits(s: Session): Promise<boolean> {
  if (!(await handEditedFiles(s)).length) return false;
  await checkpoint(s, { kind: "manual", summary: OUTSIDE });
  return true;
}

/** `move`; when files saved outside Inspa are in its way, they are recorded as a step first, and it goes ahead. */
async function pastHandEdits<T>(s: Session, move: () => Promise<T>): Promise<T> {
  try {
    return await move();
  } catch (e) {
    if (!(e instanceof SessionConflictError) || !(await recordHandEdits(s))) throw e;
    return move();
  }
}

/** The files as `patches` leave them, on top of what is in them now. Null when they don't fit. */
async function patched(s: Session, repo: Repo, patches: readonly Buffer[], back: boolean): Promise<{ from: string; to: string } | null> {
  const from = await worktreeTree(s.root, shaOf(s.checkpoints, s.cur));
  return withTempIndex(async (env) => {
    await git(repo.top, ["read-tree", from], { env });
    for (const input of patches) {
      if (!input.length) continue;
      const res = await git(repo.top, ["apply", "--cached", "--3way", ...(back ? ["-R"] : []), "-"], { env, input, ok: [0, 1] });
      if (res.code !== 0) return null;
    }
    return { from, to: await gitText(repo.top, ["write-tree"], { env }) };
  });
}

/**
 * Take back the last change made in Inspa. Returns false (and does nothing) when there is none. What changed outside Inspa
 * after it stays in the files; when it is in the same lines, only that is taken back.
 */
export async function undo(s: Session): Promise<boolean> {
  if (!lastChange(s)) return false;
  await pastHandEdits(s, async () => {
    const { change, to, top } = lastChange(s)!;
    if (!top) {
      const repo = await repoOf(s.root);
      const tree = await patched(s, repo, [await stepPatch(s, change)], true);
      if (tree) {
        await moveWorktree(s, repo, tree.from, tree.to);
        s.cur = to;
        return save(s);
      }
    }
    await goTo(s, top ? to : (liveSteps(s).at(-2) ?? 0));
  });
  return true;
}

/**
 * Bring back the change {@link undo} took back. Returns false (and does nothing) when nothing was undone. What was saved
 * outside Inspa meanwhile stays in the files: the change is then put on top of it.
 */
export async function redo(s: Session): Promise<boolean> {
  const steps = redoSteps(s);
  const to = steps.at(-1);
  if (to === undefined) return false;
  try {
    await goTo(s, to);
  } catch (e) {
    if (!(e instanceof SessionConflictError)) throw e;
    const repo = await repoOf(s.root);
    const patch = await stepPatch(s, steps[0]!);
    const tree = await patched(s, repo, [patch], false);
    if (!tree) throw e;
    if (tree.to === (await checkpointTree(s, to))) {
      await moveWorktree(s, repo, tree.from, tree.to);
      s.cur = to;
      await save(s);
    } else {
      const { sha: _sha, at, star: _star, ...step } = s.checkpoints[steps[0]!]!;
      const again = await applyStep(s, patch, step);
      again.at = at; // the same change: its chat and its drafts know it by its time
      await save(s);
    }
  }
  return true;
}

/** Go to checkpoint `n`; what was changed by hand since is kept as a step. Returns the checkpoint it left. */
export async function goBackTo(s: Session, n: number): Promise<number> {
  let from = s.cur;
  await pastHandEdits(s, () => {
    from = s.cur;
    return goTo(s, n);
  });
  return from;
}

async function blobAt(top: string, commit: string, path: string): Promise<Buffer | "too-big"> {
  const size = Number(await gitText(top, ["cat-file", "-s", `${commit}:${path}`]));
  if (size > MAX_DIFF_FILE_BYTES) return "too-big";
  return (await git(top, ["cat-file", "blob", `${commit}:${path}`])).out;
}

/** Per-file unified diffs from checkpoint `from` to checkpoint `to` (root-relative paths). */
export async function diff(s: Session, from: number, to: number): Promise<FileDiff[]> {
  checkIndex(s, from);
  checkIndex(s, to);
  const repo = await repoOf(s.root);
  const a = shaOf(s.checkpoints, from);
  const b = shaOf(s.checkpoints, to);
  const todo = await changes(repo, a, b);
  const dir = await mkdtemp(join(tmpdir(), "inspa-diff-"));
  try {
    const out: FileDiff[] = [];
    for (const c of todo.slice(0, MAX_DIFF_FILES)) {
      const before = c.status === "A" ? null : await blobAt(repo.top, a, c.path);
      const after = c.status === "D" ? null : await blobAt(repo.top, b, c.path);
      out.push(await buildFileDiff(dir, rel(repo, c.path), before, after));
    }
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** What step `n` changed: diff(n - 1, n). */
export async function stepDiff(s: Session, n: number): Promise<FileDiff[]> {
  checkIndex(s, n, 1);
  return diff(s, n - 1, n);
}

/** Step `n` as a patch {@link applyStep} takes; `back`: the one that takes it out again. */
export async function stepPatch(s: Session, n: number, back = false): Promise<Buffer> {
  checkIndex(s, n, 1);
  const pair = [shaOf(s.checkpoints, n - 1), shaOf(s.checkpoints, n)];
  const { top } = await repoOf(s.root);
  return (await git(top, ["diff", "--binary", "--no-renames", "--no-color", "--no-ext-diff", ...(back ? pair.reverse() : pair)])).out;
}

/**
 * Remove step `n` (1..last): every later checkpoint is rebuilt with step n's change
 * reverse-applied (`git apply -R --3way` on a temporary index), and the working tree
 * follows if it was at or after step n. On conflict it throws
 * {@link SessionConflictError} and leaves the session and the working tree unchanged.
 */
export async function dropStep(s: Session, n: number): Promise<void> {
  checkIndex(s, n, 1);
  const repo = await repoOf(s.root);
  const old = s.checkpoints;
  const rebuilt = await rebuildWithout(repo, old, n);
  const newCur = s.cur < n ? s.cur : s.cur - 1;
  // Throws before anything is written if the designer hand-edited affected files.
  if (s.cur >= n) await moveWorktree(s, repo, shaOf(old, s.cur), shaOf(rebuilt, newCur));
  await git(repo.top, ["update-ref", s.ref, shaOf(rebuilt, rebuilt.length - 1)]);
  s.checkpoints = rebuilt;
  s.cur = newCur;
  await save(s);
}

/**
 * The checkpoint list with step `n` removed: later checkpoints are rebuilt as new
 * (unreferenced) commits. Pure: no ref, metadata file or working-tree file is touched.
 * Throws {@link SessionConflictError} when a later step depends on step `n`.
 */
async function rebuildWithout(repo: Repo, old: Checkpoint[], n: number): Promise<Checkpoint[]> {
  const patch = (await git(repo.top, ["diff", "--binary", "--no-renames", "--no-color", "--no-ext-diff", shaOf(old, n - 1), shaOf(old, n)])).out;

  const rebuilt: Checkpoint[] = old.slice(0, n);
  let prev = shaOf(old, n - 1);
  for (let k = n + 1; k < old.length; k++) {
    const tree = await withTempIndex(async (env) => {
      await git(repo.top, ["read-tree", shaOf(old, k)], { env });
      if (patch.length) {
        const res = await git(repo.top, ["apply", "--cached", "--3way", "-R", "-"], { env, input: patch, ok: [0, 1] });
        if (res.code !== 0) {
          const unmerged = (await git(repo.top, ["ls-files", "-u", "-z"], { env })).out
            .toString()
            .split("\0")
            .filter(Boolean)
            .map((l) => l.slice(l.indexOf("\t") + 1));
          const files = [...new Set(unmerged.length ? unmerged : (await changes(repo, shaOf(old, n - 1), shaOf(old, n))).map((c) => c.path))]
            .map((p) => rel(repo, p))
            .sort();
          throw new SessionConflictError(files, `Can't drop step ${n}: step ${k} also changed ${files.join(", ")}. Nothing was changed.`);
        }
      }
      return gitText(repo.top, ["write-tree"], { env });
    });
    const orig = old[k]!;
    prev = await commitTree(repo.top, tree, prev, message(rebuilt.length, orig));
    rebuilt.push(renumberReverts({ ...orig, sha: prev }, n));
  }
  return rebuilt;
}

/** #879: a revert step's `reverts` once step `n` is gone: `n` leaves the list and the later steps move down by one. */
export function renumberReverts<C extends Pick<Checkpoint, "reverts" | "back">>(c: C, n: number): C {
  if (!c.reverts) return c;
  const reverts = c.reverts.filter((r) => r !== n).map((r) => (r > n ? r - 1 : r));
  const { reverts: _old, back, ...rest } = c;
  return { ...rest, ...(reverts.length ? { reverts } : {}), ...(back === undefined ? {} : { back: back >= n ? back - 1 : back }) } as C;
}

/**
 * A detached copy of the session up to its current checkpoint, with `steps` (1..cur)
 * left out, as {@link dropStep} would leave it. The live session, its ref, its metadata
 * file and the working tree are untouched; the copy is never saved. Used by the session
 * handoff (#206) so a designer can untick steps before handing off.
 */
export async function withoutSteps(s: Session, steps: number[]): Promise<Session> {
  const drop = [...new Set(steps)].sort((a, b) => b - a); // highest first keeps indices valid
  for (const n of drop) {
    if (!Number.isInteger(n) || n < 1 || n > s.cur) throw new RangeError(`No step ${n} to leave out (session steps are 1..${s.cur})`);
  }
  const repo = await repoOf(s.root);
  let list = s.checkpoints.slice(0, s.cur + 1);
  for (const n of drop) list = await rebuildWithout(repo, list, n);
  return { ...s, checkpoints: list, cur: list.length - 1 };
}

/** Root-relative paths that differ between checkpoints `from` and `to` (no file contents). */
export async function changedFiles(s: Session, from: number, to: number): Promise<string[]> {
  checkIndex(s, from);
  checkIndex(s, to);
  const repo = await repoOf(s.root);
  return (await changes(repo, shaOf(s.checkpoints, from), shaOf(s.checkpoints, to))).map((c) => rel(repo, c.path));
}

/** Root-relative paths and git change status (`A`, `M`, `D`, ...) between checkpoints `from` and `to` (no blob reads). */
export async function changedStatuses(s: Session, from: number, to: number): Promise<Array<{ file: string; status: string }>> {
  checkIndex(s, from);
  checkIndex(s, to);
  const repo = await repoOf(s.root);
  return (await changes(repo, shaOf(s.checkpoints, from), shaOf(s.checkpoints, to))).map((c) => ({ file: rel(repo, c.path), status: c.status }));
}

/** Tree id of checkpoint `n`. */
export async function checkpointTree(s: Session, n: number): Promise<string> {
  checkIndex(s, n);
  return gitText(s.root, ["rev-parse", `${shaOf(s.checkpoints, n)}^{tree}`]);
}

/**
 * The content of `file` (root-relative) as it was at checkpoint `n` (0 = the session start), or
 * null when the file didn't exist then. Used by "Reset element to session start" (#470).
 */
export async function fileAtCheckpoint(s: Session, n: number, file: string): Promise<Buffer | null> {
  checkIndex(s, n);
  const repo = await repoOf(s.root);
  const path = repo.prefix + file.replace(/\\/g, "/").replace(/^\.\//, "");
  const res = await git(repo.top, ["cat-file", "blob", `${shaOf(s.checkpoints, n)}:${path}`], { ok: [0, 128] });
  return res.code === 0 ? res.out : null;
}

/** Files (root-relative) changed by hand since the current checkpoint: the working tree vs. checkpoint `cur`. */
export async function handEditedFiles(s: Session): Promise<string[]> {
  const repo = await repoOf(s.root);
  const cur = shaOf(s.checkpoints, s.cur);
  return (await changes(repo, cur, await worktreeTree(s.root, cur))).map((c) => rel(repo, c.path)).sort();
}

/** Top-relative paths with unmerged entries in a temporary index, after a failed `apply --3way`. */
async function unmergedPaths(top: string, env: Record<string, string>): Promise<string[]> {
  const raw = (await git(top, ["ls-files", "-u", "-z"], { env })).out.toString();
  return [
    ...new Set(
      raw
        .split("\0")
        .filter(Boolean)
        .map((l) => l.slice(l.indexOf("\t") + 1)),
    ),
  ];
}

/** Top-relative paths a `git diff` patch touches (`diff --git a/x b/x` headers). */
function patchPaths(patch: Buffer): string[] {
  const out = new Set<string>();
  for (const m of patch.toString("utf8").matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)) out.add(m[2]!);
  return [...out];
}

/**
 * Apply a patch (a `git diff --binary` between two commits of this repo, top-relative
 * paths) to the working tree as one new step (#208, "Continue with this option"):
 *
 * 1. The patch is applied with `git apply --cached --3way` on a temporary index holding
 *    the current working tree, so it lands on top of the session's latest state even when
 *    the patch was made from an older commit. If any hunk conflicts, it throws
 *    {@link SessionConflictError} naming the files, and nothing (files or session) changes.
 * 2. Hand edits since the current checkpoint are first recorded as their own `manual`
 *    step, so the new step holds only the patch's change.
 * 3. Only the files the patch changed are written. The step is checkpointed with `input`.
 *
 * Several patches are applied one after another, as one step: all of them or none. Like {@link checkpoint}, this keeps
 * what was undone. Returns the new checkpoint.
 */
export async function applyStep(s: Session, patch: Buffer | Buffer[], step: CheckpointInput): Promise<Checkpoint> {
  const patches = [patch].flat().filter((p) => p.length);
  if (!patches.length) throw new Error("Nothing to apply: that option didn't change any files.");
  const input = await credited(s.root, step);
  const repo = await repoOf(s.root);
  const cur = shaOf(s.checkpoints, s.cur);
  const tree = await worktreeTree(s.root, cur);
  const next = await withTempIndex(async (env) => {
    await git(repo.top, ["read-tree", tree], { env });
    for (const input of patches) {
      const res = await git(repo.top, ["apply", "--cached", "--3way", "-"], { env, input, ok: [0, 1] });
      if (res.code === 0) continue;
      const unmerged = await unmergedPaths(repo.top, env);
      const files = (unmerged.length ? unmerged : patchPaths(input)).map((p) => rel(repo, p)).sort();
      throw new SessionConflictError(
        files,
        `Can't apply it: ${files.join(", ")} changed since the options were made, in the same places. ` +
          `Nothing was changed. Undo or revert those edits, or ask for options again.`,
      );
    }
    return gitText(repo.top, ["write-tree"], { env });
  });

  if ((await changes(repo, cur, tree)).length) {
    await checkpoint(s, { kind: "manual", summary: "Edits made outside Inspa" });
  }
  const { list, parent } = await nextPlace(s);
  const n = list.length;
  const sha = await commitTree(repo.top, next, parent, message(n, input));
  // The working tree equals `parent` now (it was just checkpointed), so this writes only the patched files.
  await moveWorktree(s, repo, parent, sha);
  await git(repo.top, ["update-ref", s.ref, sha]);
  const cp: Checkpoint = { ...input, sha, at: new Date().toISOString() };
  s.checkpoints = [...list, cp];
  s.cur = n;
  await save(s);
  stepAdded(s, n);
  return cp;
}

/**
 * Undo earlier steps without losing the ones after them (Changes, "Undo this change"): each of `steps`
 * (1..cur) has its own change reverse-applied (`git apply -R --3way`, newest first) onto the current
 * files, and the result is recorded as **one** new step (`input`, usually kind `revert`). History is not
 * rewritten: the reverted steps stay listed, and linear Undo of the new step brings their change back.
 *
 * Hand edits since the current checkpoint are first recorded as their own `manual` step (as
 * {@link applyStep} does). When a later step or a hand edit changed the same lines, it throws
 * {@link SessionConflictError} naming the files, and nothing (files or session) changes. When the
 * changes are already gone from the current files it throws an `Error` and changes nothing.
 */
export async function revertSteps(s: Session, steps: number[], step: CheckpointInput): Promise<Checkpoint> {
  const input = await credited(s.root, step);
  const todo = [...new Set(steps)].sort((a, b) => b - a);
  if (!todo.length) throw new RangeError("Pick at least one step to undo.");
  for (const n of todo) {
    if (!Number.isInteger(n) || n < 1 || n > s.cur) throw new RangeError(`No step ${n} to undo (the files are at steps 1..${s.cur})`);
  }
  const repo = await repoOf(s.root);
  const cur = shaOf(s.checkpoints, s.cur);
  const tree = await worktreeTree(s.root, cur);
  const next = await withTempIndex(async (env) => {
    let at = tree;
    await git(repo.top, ["read-tree", at], { env });
    for (const n of todo) {
      at = await gitText(repo.top, ["write-tree"], { env });
      const patch = (
        await git(repo.top, ["diff", "--binary", "--no-renames", "--no-color", "--no-ext-diff", shaOf(s.checkpoints, n - 1), shaOf(s.checkpoints, n)])
      ).out;
      if (!patch.length) continue;
      const res = await git(repo.top, ["apply", "--cached", "--3way", "-R", "-"], { env, input: patch, ok: [0, 1] });
      if (res.code !== 0) {
        if (s.checkpoints[n]!.kind === "inspector" && (await undoInWords(repo, s, n, at, env))) continue;
        const unmerged = await unmergedPaths(repo.top, env);
        const files = (unmerged.length ? unmerged : patchPaths(patch)).map((p) => rel(repo, p)).sort();
        throw new SessionConflictError(
          files,
          `Can't undo change ${n}: a later change also edited ${files.join(", ")} in the same place. Nothing was changed. ` +
            `Undo the later change first, or make the edit again by hand.`,
        );
      }
    }
    return gitText(repo.top, ["write-tree"], { env });
  });
  if (next === tree) throw new Error("Nothing to undo: the current files no longer have those changes.");

  if ((await changes(repo, cur, tree)).length) {
    await checkpoint(s, { kind: "manual", summary: "Edits made outside Inspa" });
  }
  const { list, parent } = await nextPlace(s);
  const n = list.length;
  const sha = await commitTree(repo.top, next, parent, message(n, input));
  // The working tree equals `parent` now, so this writes only the reverted files.
  await moveWorktree(s, repo, parent, sha);
  await git(repo.top, ["update-ref", s.ref, sha]);
  const cp: Checkpoint = { ...input, sha, at: new Date().toISOString() };
  s.checkpoints = [...list, cp];
  s.cur = n;
  await save(s);
  stepAdded(s, n);
  return cp;
}

/** Step `n` taken out of the tree `at` word by word, into the index of `env`. False: a later change is on the same words. */
async function undoInWords(repo: Repo, s: Session, n: number, at: string, env: Record<string, string>): Promise<boolean> {
  const [a, b] = [shaOf(s.checkpoints, n - 1), shaOf(s.checkpoints, n)];
  const files: Array<{ path: string; before: string; after: string; done: { text: string; kept: boolean } }> = [];
  for (const c of await changes(repo, a, b)) {
    if (c.status !== "M") return false;
    const [before, after, now] = (await Promise.all([a, b, at].map((t) => blobAt(repo.top, t, c.path).catch(() => null)))).map((x) =>
      x instanceof Buffer ? x.toString("utf8") : undefined,
    );
    if (before === undefined || after === undefined || now === undefined || after.includes("\0")) return false;
    const done = undoWords(before, after, now);
    if (!done) return false;
    files.push({ path: c.path, before, after, done });
  }
  const kept = files.some((f) => f.done.kept);
  const write = kept ? files.filter((f) => f.done.kept) : files;
  if (files.some((f) => !write.includes(f) && !onlyAddsClass(f.before, f.after))) return false;
  await git(repo.top, ["read-tree", at], { env });
  for (const f of write) {
    const mode = (await gitText(repo.top, ["ls-files", "-s", "--", f.path], { env })).split(" ")[0]!;
    const sha = (await git(repo.top, ["hash-object", "-w", "--stdin"], { env, input: Buffer.from(f.done.text) })).out.toString().trim();
    await git(repo.top, ["update-index", "--cacheinfo", `${mode},${sha},${f.path}`], { env });
  }
  return true;
}

/** Thrown when a session switch (or a fork that switches) is asked for while an edit is running (#493). */
export class SessionBusyError extends Error {
  constructor(message = "An edit is still running. Wait for it to finish, then try again.") {
    super(message);
    this.name = "SessionBusyError";
  }
}

/**
 * Fork session (#493): a new session that shares `sessionId`'s history up to `atStep`
 * (default: its current step). The fork gets its own id, private ref and metadata file, and
 * its checkpoints are the very same commits as the source's first `atStep + 1`, so nothing is
 * copied or rewritten; the source session (its ref, steps, redo tail and metadata) is untouched.
 * The fork's current step is `atStep`. The working tree is not moved: call
 * {@link switchSession} to bring the canvas to the fork.
 */
export async function forkSession(root: string, sessionId: string, opts: { atStep?: number; name?: string } = {}): Promise<Session> {
  const src = await loadSession(root, sessionId);
  const n = opts.atStep ?? src.cur;
  checkIndex(src, n);
  let name = opts.name?.trim().slice(0, 120) ?? "";
  if (!name) {
    // Default name; numbered when forking twice from the same step so the switcher can tell them apart.
    const base = `${src.name} (fork from step ${n})`.slice(0, 110);
    const taken = new Set((await listSessions(root)).map((x) => x.name));
    name = base;
    for (let i = 2; taken.has(name); i++) name = `${base} #${i}`;
  }
  const id = newId(name);
  const ref = SESSION_REF_PREFIX + id;
  const checkpoints = src.checkpoints.slice(0, n + 1).map((c) => ({ ...c, ...(c.also ? { also: c.also.map((a) => ({ ...a })) } : {}) }));
  await git(src.root, ["update-ref", ref, shaOf(checkpoints, n)]);
  const now = new Date().toISOString();
  const s: Session = {
    id,
    name,
    root: src.root,
    base: src.base,
    ref,
    createdAt: now,
    cur: n,
    checkpoints,
    forkedFrom: { id: src.id, step: n },
  };
  await save(s);
  return s;
}

/**
 * Bring the working tree from session `from` (at its current step) to session `to` (at its
 * current step), rewriting only the files that differ, and mark `to` as the active session.
 * Neither session's steps change. Refuses with {@link SessionBusyError} while an edit is
 * running and with {@link SessionConflictError} when a file it would rewrite was edited by
 * hand since `from`'s current step; either way nothing is written.
 */
export async function switchSession(from: Session, to: Session): Promise<void> {
  if (isEditRunning(from.root)) throw new SessionBusyError();
  if (resolve(from.root) !== resolve(to.root)) throw new Error("Can't switch between sessions of different projects.");
  const repo = await repoOf(from.root);
  await moveWorktree(from, repo, shaOf(from.checkpoints, from.cur), shaOf(to.checkpoints, to.cur));
  await touchSession(to);
}

/** Note that the session is the one in use now. */
export async function touchSession(s: Session): Promise<void> {
  s.activeAt = new Date().toISOString();
  await save(s);
}

/** What {@link switchSession} from `from` to `to` changes on disk (root-relative): files rewritten, files removed. */
export async function filesBetween(from: Session, to: Session): Promise<{ restored: string[]; removed: string[] }> {
  const repo = await repoOf(from.root);
  const todo = await changes(repo, shaOf(from.checkpoints, from.cur), shaOf(to.checkpoints, to.cur));
  return {
    restored: todo
      .filter((c) => c.status !== "D")
      .map((c) => rel(repo, c.path))
      .sort(),
    removed: todo
      .filter((c) => c.status === "D")
      .map((c) => rel(repo, c.path))
      .sort(),
  };
}

/** Delete a session's metadata and private ref (#493: a fork whose switch was refused). */
export async function deleteSession(s: Session): Promise<void> {
  await git(s.root, ["update-ref", "-d", s.ref], { ok: [0, 1] });
  await rm(join(sessionsDir(s.root), `${s.id}.json`), { force: true });
}
