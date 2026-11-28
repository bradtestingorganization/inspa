/**
 * Inspa's per-project scratch directory (`<project>/.inspa/`) and lockfile.
 *
 * `.inspa/` is the git-ignored half of inspa's project state: caches, worktrees, screenshots, the
 * lock. What the team shares (canvas, house rules, drafts) goes in the committed design workspace,
 * `<project>/inspa/` (`design-workspace.ts`, #27). The `!rules.md` exception below stays while
 * `.inspa/rules.md` is still read as a fallback (`rules.ts`).
 *
 * - {@link ensureScratchDir} creates `.inspa/` with a `.gitignore` of `*`, so
 *   worktrees, locks and screenshots never show up in the user's `git status`
 *   and we never touch the user's own `.gitignore`.
 * - {@link acquireProjectLock} writes `.inspa/lock` (pid + port + url) so a
 *   second `inspa` on the same project refuses to start instead of letting two
 *   agents edit the same files. Locks left by dead processes are taken over.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export const SCRATCH_DIR = ".inspa";
/**
 * Contents of `.inspa/.gitignore`: ignore everything, including the file itself, except the
 * team's house rules (`.inspa/rules.md`, #1380), which are meant to be committed.
 */
export const SCRATCH_GITIGNORE =
  "# Inspa scratch state (worktrees, locks, screenshots). Never committed.\n*\n# House rules are shared with the team.\n!rules.md\n";

/** Create `<root>/.inspa/` (if needed) with its self-ignoring `.gitignore`. Returns the dir. */
export async function ensureScratchDir(root: string): Promise<string> {
  const dir = path.join(path.resolve(root), SCRATCH_DIR);
  await mkdir(dir, { recursive: true });
  const ignore = path.join(dir, ".gitignore");
  const current = existsSync(ignore) ? await readFile(ignore, "utf8") : null;
  if (current !== SCRATCH_GITIGNORE) await writeFile(ignore, SCRATCH_GITIGNORE, "utf8");
  return dir;
}

export interface LockInfo {
  pid: number;
  port?: number;
  url?: string;
  startedAt: string;
}

export class ProjectLockedError extends Error {
  override name = "ProjectLockedError";
  constructor(
    readonly root: string,
    readonly holder: LockInfo,
  ) {
    super(
      `Inspa is already running for ${root} (pid ${holder.pid}${holder.url ? `, ${holder.url}` : holder.port ? `, port ${holder.port}` : ""}). ` +
        `Use that one, or stop it (Ctrl+C in its terminal) first. ` +
        `Two Inspa sessions on one project would let two agents edit the same files.`,
    );
  }
}

export interface ProjectLock {
  file: string;
  info: LockInfo;
  /** Record the port/url once the server is listening. */
  update(patch: Partial<Pick<LockInfo, "port" | "url">>): Promise<void>;
  /** Remove the lock if it is still ours. Safe to call more than once; synchronous so it works on exit. */
  release(): void;
}

export interface LockOptions {
  pid?: number;
  /** Is `pid` alive? Default: `process.kill(pid, 0)`. */
  isAlive?: (pid: number) => boolean;
}

export function lockFile(root: string): string {
  return path.join(path.resolve(root), SCRATCH_DIR, "lock");
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: exists, but owned by someone else.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function parseLock(text: string): LockInfo | null {
  try {
    const v = JSON.parse(text) as Partial<LockInfo>;
    return typeof v.pid === "number" ? (v as LockInfo) : null;
  } catch {
    return null;
  }
}

/** Read the current lock, if any (null when missing or unreadable). */
export function readProjectLock(root: string): LockInfo | null {
  try {
    return parseLock(readFileSync(lockFile(root), "utf8"));
  } catch {
    return null;
  }
}

/**
 * Take `<root>/.inspa/lock`. Throws {@link ProjectLockedError} when a live
 * process holds it; a lock from a dead (or our own) pid, or a corrupt one, is taken over.
 */
export async function acquireProjectLock(root: string, opts: LockOptions = {}): Promise<ProjectLock> {
  const pid = opts.pid ?? process.pid;
  const alive = opts.isAlive ?? isPidAlive;
  const abs = path.resolve(root);
  await ensureScratchDir(abs);
  const file = lockFile(abs);
  const info: LockInfo = { pid, startedAt: new Date().toISOString() };

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const fh = await open(file, "wx");
      try {
        await fh.writeFile(JSON.stringify(info) + "\n", "utf8");
      } finally {
        await fh.close();
      }
      return makeLock(file, info);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const text = await readFile(file, "utf8").catch(() => null);
    if (text === null) continue; // removed in between; retry
    const holder = parseLock(text);
    // An empty file may be another process between create and write: give it a moment.
    if (!holder && text.trim() === "" && attempt === 0) {
      await new Promise((r) => setTimeout(r, 50));
      continue;
    }
    if (holder && holder.pid !== pid && alive(holder.pid)) throw new ProjectLockedError(abs, holder);
    await rm(file, { force: true }); // stale: take it over
  }
  throw new Error(`Could not take the Inspa lock ${file}`);
}

function makeLock(file: string, info: LockInfo): ProjectLock {
  let released = false;
  return {
    file,
    info,
    async update(patch) {
      if (released) return;
      Object.assign(info, patch);
      await writeFile(file, JSON.stringify(info) + "\n", "utf8");
    },
    release() {
      if (released) return;
      released = true;
      try {
        const current = parseLock(readFileSync(file, "utf8"));
        if (current && current.pid !== info.pid) return; // someone took it over; not ours
        rmSync(file, { force: true });
      } catch {
        /* already gone */
      }
    },
  };
}
