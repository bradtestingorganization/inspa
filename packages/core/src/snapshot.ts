/**
 * Snapshot + undo of an agent edit, without touching the user's other work.
 *
 *   const snap = await snapshot(root);        // before the agent runs
 *   await agent.run(task, { cwd: root });
 *   const edit = await recordEdit(snap);      // right after the agent finishes
 *   ...
 *   await restore(edit);                      // "undo that edit"
 *
 * How it works: every non-ignored file under `root` (tracked + untracked) is
 * hashed byte-for-byte with `git hash-object --no-filters`. The "before" blobs
 * are written into the repo's object store (unreferenced objects, collected by
 * a later `git gc`), so `restore` can bring back the exact bytes, CRLF included.
 * Nothing touches the index, HEAD, refs, stashes or files outside the edit.
 *
 * Files the agent changed = files whose hash differs between `before` and
 * `after`. `restore` reverts only those, and refuses (UndoConflictError) if
 * any of them changed again after the edit, so it never clobbers user work.
 * Ignored files (.gitignore) and non-regular files (symlinks, submodules) are
 * not tracked.
 */
import { spawn } from "node:child_process";
import { lstat, mkdir, readdir, rmdir, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";

/** path (relative to root, forward slashes) → git blob id. */
export type FileHashes = Record<string, string>;

export interface Snapshot {
  /** Absolute project root the snapshot was taken in. */
  root: string;
  /** Working-tree state before the edit. Blobs are stored in the git object store. */
  before: FileHashes;
  /** Working-tree state right after the edit (set by `recordEdit`). */
  after?: FileHashes;
}

export interface RestoreResult {
  /** Files written back to their pre-edit content (modified or deleted by the agent). */
  restored: string[];
  /** Files the agent created, now deleted. */
  removed: string[];
}

/** Thrown when undo would overwrite changes made after the agent's edit. */
export class UndoConflictError extends Error {
  readonly files: string[];
  constructor(files: string[]) {
    super(
      `Can't undo: ${files.join(", ")} changed after the agent's edit. ` +
        `Undo would overwrite those changes, so nothing was reverted.`,
    );
    this.name = "UndoConflictError";
    this.files = files;
  }
}

function git(cwd: string, args: string[], input?: string): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const child = spawn("git", ["-c", "core.quotepath=off", ...args], {
      cwd,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on("data", (d: Buffer) => out.push(d));
    child.stderr?.on("data", (d: Buffer) => err.push(d));
    child.on("error", (e) => fail(new Error(`Could not run git: ${e.message}`)));
    child.on("close", (code) => {
      if (code === 0) ok(Buffer.concat(out));
      else fail(new Error(`git ${args[0]} failed: ${Buffer.concat(err).toString().trim()}`));
    });
    if (input !== undefined && child.stdin) {
      child.stdin.on("error", () => undefined); // surfaced via the exit code instead
      child.stdin.end(input);
    }
  });
}

/** Hash every non-ignored regular file under `root`. `write` stores the blobs. */
async function hashTree(root: string, write: boolean): Promise<FileHashes> {
  try {
    await git(root, ["rev-parse", "--is-inside-work-tree"]);
  } catch {
    throw new Error(`Undo needs a git repository, and ${root} is not inside one`);
  }
  const listed = (await git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]))
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
  const files: string[] = [];
  for (const file of [...new Set(listed)].sort()) {
    // Skip tracked-but-deleted paths, symlinks and submodule directories.
    const st = await lstat(join(root, file)).catch(() => undefined);
    if (st?.isFile()) files.push(file);
  }
  if (files.length === 0) return {};
  const args = ["hash-object", "--no-filters", "--stdin-paths"];
  if (write) args.splice(1, 0, "-w");
  // Absolute paths: `--stdin-paths` resolves relative paths from the repo's top
  // level, not the cwd, so relative ones break when `root` is a subdirectory.
  const ids = (await git(root, args, files.map((f) => join(root, f)).join("\n") + "\n")).toString("utf8").trim().split("\n");
  if (ids.length !== files.length) throw new Error("git hash-object returned an unexpected number of ids");
  const out: FileHashes = {};
  files.forEach((f, i) => (out[f] = ids[i] as string));
  return out;
}

/** Paths whose hash differs between two states (including added/removed), sorted. */
function diff(a: FileHashes, b: FileHashes): string[] {
  const paths = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...paths].filter((p) => a[p] !== b[p]).sort();
}

/**
 * Record the working tree under `root` before an agent edit. Read-only apart
 * from adding blob objects to `.git/objects`: the index, HEAD and the user's
 * uncommitted changes are untouched.
 */
export async function snapshot(root: string): Promise<Snapshot> {
  const abs = resolve(root);
  return { root: abs, before: await hashTree(abs, true) };
}

/** Record the state right after the agent's edit, so `restore` can detect later user changes. */
export async function recordEdit(snap: Snapshot): Promise<Snapshot> {
  return { ...snap, after: await hashTree(snap.root, false) };
}

/** Files the agent changed (before → after), or everything changed since the snapshot if `after` is unset. */
export async function changedSince(snap: Snapshot): Promise<string[]> {
  return diff(snap.before, snap.after ?? (await hashTree(snap.root, false)));
}

/**
 * Undo the agent's edit: revert exactly the files that changed between
 * `before` and `after` — modified files get their old bytes back, created
 * files are deleted, deleted files are recreated. Other files are untouched.
 *
 * Throws UndoConflictError (and changes nothing) if any of those files was
 * modified again after `recordEdit`. Without `recordEdit`, every change since
 * the snapshot is treated as the agent's and reverted.
 */
export async function restore(snap: Snapshot): Promise<RestoreResult> {
  const now = await hashTree(snap.root, false);
  const after = snap.after ?? now;
  const files = diff(snap.before, after);
  const conflicts = files.filter((f) => now[f] !== after[f]);
  if (conflicts.length) throw new UndoConflictError(conflicts);

  // Read every blob first, so a missing object fails before anything is written.
  const contents = new Map<string, Buffer>();
  for (const f of files) {
    const id = snap.before[f];
    if (id) contents.set(f, await git(snap.root, ["cat-file", "blob", id]));
  }

  const result: RestoreResult = { restored: [], removed: [] };
  for (const f of files) {
    const abs = join(snap.root, ...f.split("/"));
    const content = contents.get(f);
    if (content) {
      await mkdir(dirname(abs), { recursive: true });
      await writeFileAtomic(abs, content);
      result.restored.push(f);
    } else {
      await unlink(abs).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "ENOENT") throw e;
      });
      result.removed.push(f);
      await removeEmptyDirs(snap.root, f, snap.before);
    }
  }
  return result;
}

/** Remove now-empty parent directories of `file` that held no files before the edit. */
async function removeEmptyDirs(root: string, file: string, before: FileHashes): Promise<void> {
  const parts = file.split("/").slice(0, -1);
  while (parts.length) {
    const rel = parts.join("/");
    if (Object.keys(before).some((p) => p.startsWith(rel + "/"))) return;
    const abs = join(root, ...parts);
    const entries = await readdir(abs).catch(() => undefined);
    if (!entries || entries.length) return;
    await rmdir(abs).catch(() => undefined);
    parts.pop();
  }
}
